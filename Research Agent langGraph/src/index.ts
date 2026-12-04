import 'dotenv/config';
import { createReactAgent } from "@langchain/langgraph/prebuilt";
import { createModel } from "./model.js";
import { tool } from "@langchain/core/tools";
import { z } from "zod";

const searchTool = tool(
  async ({ query }) => {
    const results: Record<string, string> = {
      "LangGraph": "LangGraph 是 LangChain 团队开发的图编排框架，核心概念是 StateGraph，用节点和边来描述 Agent 的执行流程。",
      "Agent Loop": "Agent Loop 是 AI Agent 的核心运行机制，本质是 while(true) { think → act → observe } 循环。",
    };
    const key = Object.keys(results).find(k => query.includes(k));
    return key ? results[key] : `没有找到关于「${query}」的信息`;
  },
  {
    name: "search",
    description: "搜索技术资料",
    schema: z.object({ query: z.string().describe("搜索关键词") }),
  }
);

const writeNoteTool = tool(
  async ({ title, content }) => {
    console.log(`\n📝 笔记已保存：${title}\n---\n${content}\n---`);
    return `笔记「${title}」保存成功`;
  },
  {
    name: "write_note",
    description: "把研究结果写成笔记保存下来",
    schema: z.object({
      title: z.string().describe("笔记标题"),
      content: z.string().describe("笔记内容"),
    }),
  }
);

const agent = createReactAgent({
  llm: createModel(),
  tools: [searchTool, writeNoteTool],
});

async function main() {
  const result = await agent.invoke({
    messages: [{ role: "user", content: "帮我搜索一下 LangGraph 的资料，然后写一篇笔记总结" }],
  });
  console.log("\n最终回复:", result.messages.at(-1)?.content);
}
main().catch(console.error);
