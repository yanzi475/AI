// src/index.ts — 完整的 LangGraph 研究助手
import 'dotenv/config';
import { StateGraph, START, END, Annotation, interrupt, Command, MemorySaver } from "@langchain/langgraph";
import { createModel } from "./model.js";
import { tool } from "@langchain/core/tools";
import { BaseMessage, AIMessage, ToolMessage } from "@langchain/core/messages";
import { z } from "zod";

// ===== 工具定义 =====
const searchTool = tool(
  async ({ query }) => {
    const db: Record<string, string> = {
      "LangGraph": "LangGraph 是 LangChain 团队开发的图编排框架，核心是 StateGraph，用节点和边描述执行流程。支持 checkpoint 持久化和 interrupt 人工审核。",
      "Agent": "Agent 的核心是 while(true) { think → act → observe } 循环，通过 Function Calling 调用外部工具。",
      "Harness": "Harness 是模型外面的壳——一组组件，每个组件对应一个模型的局限性假设。",
    };
    const key = Object.keys(db).find(k => query.includes(k));
    return key ? db[key] : `没有找到「${query}」的信息`;
  },
  { name: "search", description: "搜索技术资料", schema: z.object({ query: z.string() }) }
);

const writeNoteTool = tool(
  async ({ title, content }) => {
    console.log(`\n📝 [笔记] ${title}\n${content}\n`);
    return `笔记「${title}」保存成功`;
  },
  {
    name: "write_note",
    description: "写研究笔记",
    schema: z.object({ title: z.string(), content: z.string() }),
  }
);

const tools = [searchTool, writeNoteTool];
const toolMap = Object.fromEntries(tools.map(t => [t.name, t]));

// ===== 状态 =====
const AgentState = Annotation.Root({
  messages: Annotation<BaseMessage[]>({
    reducer: (curr, update) => [...curr, ...update],
    default: () => [],
  }),
  turnCount: Annotation<number>({
    reducer: (_, v) => v,
    default: () => 0,
  }),
});

// ===== 节点 =====
const model = createModel().bindTools(tools);
const MAX_TURNS = 5;

async function callModel(state: typeof AgentState.State) {
  const response = await model.invoke(state.messages);
  return { messages: [response], turnCount: state.turnCount + 1 };
}

async function humanReview(state: typeof AgentState.State) {
  const last = state.messages.at(-1) as AIMessage;
  const calls = last.tool_calls ?? [];

  const decision = interrupt({
    question: "允许执行以下工具调用？",
    tools: calls.map(tc => `${tc.name}(${JSON.stringify(tc.args)})`),
  });

  if (decision === "reject") {
    return {
      messages: calls.map(tc =>
        new ToolMessage({ content: "用户拒绝了此操作", tool_call_id: tc.id! })
      ),
    };
  }
  return { messages: [] };
}

async function callTools(state: typeof AgentState.State) {
  const last = state.messages.at(-1) as AIMessage;
  const calls = last.tool_calls ?? [];
  const results = await Promise.all(
    calls.map(async tc => {
      const fn = toolMap[tc.name];
      const result = await fn.invoke(tc.args);
      return new ToolMessage({
        content: typeof result === "string" ? result : JSON.stringify(result),
        tool_call_id: tc.id!,
      });
    })
  );
  return { messages: results };
}

// ===== 组装图 =====
const graph = new StateGraph(AgentState)
  .addNode("agent", callModel)
  .addNode("review", humanReview)
  .addNode("tools", callTools)
  .addEdge(START, "agent")
  .addConditionalEdges("agent", (state) => {
    if (state.turnCount >= MAX_TURNS) return END;
    const last = state.messages.at(-1) as AIMessage;
    return last.tool_calls?.length ? "review" : END;
  })
  .addConditionalEdges("review", (state) => {
    const last = state.messages.at(-1);
    return last instanceof ToolMessage ? "agent" : "tools";
  })
  .addEdge("tools", "agent")
  .compile({ checkpointer: new MemorySaver() });

// ===== 运行（交互式审核）=====
import { createInterface } from "node:readline";

async function main() {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q: string) => new Promise<string>(r => rl.question(q, r));

  const config = { configurable: { thread_id: "session-1" } };

  console.log("=== 发送请求 ===\n");
  let currentStream = await graph.stream(
    { messages: [{ role: "user", content: "帮我搜索 LangGraph 和 Agent 的资料，写一篇对比笔记" }] },
    { ...config, streamMode: "updates" }
  );

  while (true) {
    let needsReview = false;

    for await (const chunk of currentStream) {
      const node = Object.keys(chunk)[0];
      if (node === "agent") {
        const msg = chunk[node].messages[0] as AIMessage;
        if (msg.tool_calls?.length) {
          console.log(`[TOOL] ${msg.tool_calls.map((tc: any) => `${tc.name}(${JSON.stringify(tc.args)})`).join(", ")}`);
        } else {
          console.log(`\n[REPLY] ${msg.content}`);
        }
      }
      if (node === "tools") {
        chunk[node].messages.forEach((m: any) => console.log(`[RES] ${m.content}`));
      }
      if (node === "__interrupt__") {
        needsReview = true;
      }
    }

    if (!needsReview) break;

    const answer = await ask("\nApprove? (y/n): ");
    const decision = answer.trim().toLowerCase() === "y" ? "approve" : "reject";
    console.log(decision === "approve" ? "\n=== Approved ===\n" : "\n=== Rejected ===\n");

    currentStream = await graph.stream(
      new Command({ resume: decision }),
      { ...config, streamMode: "updates" }
    );
  }

  rl.close();
}
main().catch(console.error);
