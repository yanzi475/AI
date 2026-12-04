import 'dotenv/config';
import { ChatOpenAI } from "@langchain/openai";
import { BaseChatModel, type BaseChatModelCallOptions } from "@langchain/core/language_models/chat_models";
import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";
import type { BindToolsInput } from "@langchain/core/language_models/chat_models";

class MockResearchModel extends BaseChatModel<BaseChatModelCallOptions> {
  _llmType() { return "mock-research"; }

  bindTools(_tools: BindToolsInput[]): this {
    return this;
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    await new Promise(r => setTimeout(r, 100));

    const toolMsgs = messages.filter(m => m._getType() === "tool");
    const contents = toolMsgs.map(m => typeof m.content === 'string' ? m.content : '');

    const wasRejected = contents.some(c => c.includes("拒绝"));
    const hasSearch = contents.some(c => c.includes("LangGraph") || c.includes("Agent") || c.includes("Harness"));
    const hasNote = contents.some(c => c.includes("保存成功"));

    if (wasRejected) {
      const msg = new AIMessage({
        content: "好的，我不再执行被拒绝的操作了。如果你有其他需求，可以告诉我。",
      });
      return { generations: [{ text: msg.content as string, message: msg }] };
    }

    if (!hasSearch) {
      const msg = new AIMessage({
        content: "",
        tool_calls: [{ name: "search", args: { query: "LangGraph" }, id: `call_${Date.now()}_1`, type: "tool_call" as const }],
      });
      return { generations: [{ text: "", message: msg }] };
    }

    if (!hasNote) {
      const searchContent = contents.find(c => c.includes("LangGraph")) || "LangGraph 信息";
      const msg = new AIMessage({
        content: "",
        tool_calls: [{
          name: "write_note",
          args: { title: "LangGraph 研究笔记", content: `基于搜索整理：\n${searchContent}` },
          id: `call_${Date.now()}_2`,
          type: "tool_call" as const,
        }],
      });
      return { generations: [{ text: "", message: msg }] };
    }

    const msg = new AIMessage({
      content: "研究完成！LangGraph 的核心是 StateGraph，用节点和边描述 Agent 的执行流程，支持 checkpoint 持久化和 interrupt 人工审核。",
    });
    return { generations: [{ text: msg.content as string, message: msg }] };
  }
}

export function createModel() {
  const apiKey = process.env.DASHSCOPE_API_KEY;

  if (apiKey) {
    console.log("使用 DashScope Qwen 模型\n");
    return new ChatOpenAI({
      model: "qwen-plus-latest",
      temperature: 0,
      apiKey,
      configuration: { baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1" },
    });
  }

  console.log("使用 Mock 模型（在 .env 中设置 DASHSCOPE_API_KEY 可切换到 Qwen）\n");
  return new MockResearchModel({});
}
