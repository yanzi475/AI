import 'dotenv/config';
import { StateGraph, START, END, Annotation } from "@langchain/langgraph";
import { createModel } from "./model.js";
import { tool } from "@langchain/core/tools";
import { BaseMessage, AIMessage, ToolMessage } from "@langchain/core/messages";
import { z } from "zod";

// ========== 1. 定义工具 ==========
const searchTool = tool(
  async ({ query }) => {
    const results: Record<string, string> = {
      "LangGraph": "LangGraph 是 LangChain 团队开发的图编排框架，核心是 StateGraph。",
      "Agent": "Agent 的核心是 while(true) { think → act → observe } 循环。",
    };
    const key = Object.keys(results).find(k => query.includes(k));
    return key ? results[key] : `没有找到「${query}」的信息`;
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
    description: "把研究结果写成笔记",
    schema: z.object({
      title: z.string().describe("笔记标题"),
      content: z.string().describe("笔记内容"),
    }),
  }
);

const tools = [searchTool, writeNoteTool];
const toolMap = Object.fromEntries(tools.map(t => [t.name, t]));

const MAX_TURNS = 5;

// ========== 2. 定义状态 ==========
const AgentState = Annotation.Root({   // 定义图的全局状态结构
  messages: Annotation<BaseMessage[]>({
    reducer: (current, update) => [...current, ...update],  // 追加策略：新消息拼到末尾
    default: () => [],                                       // 初始值：空数组
  }),
  // 保险丝
   turnCount: Annotation<number>({
    reducer: (_, update) => update,
    default: () => 0,
  }),
});

// ========== 3. 定义节点 ==========
// bindTools：把工具列表绑到模型上，模型才知道可以调哪些工具
const model = createModel().bindTools(tools);

// 节点函数签名：接收当前完整状态 → 返回状态的局部更新（由 reducer 合并）
async function callModel(state: typeof AgentState.State) {
  const response = await model.invoke(state.messages);  // 把消息列表发给模型
  return { messages: [response] };                       // 返回的消息会被 reducer 追加到 state.messages
}

async function callTools(state: typeof AgentState.State) {
  const lastMessage = state.messages.at(-1) as AIMessage;
  const toolCalls = lastMessage.tool_calls ?? [];  // 从模型回复中取出工具调用列表

  const results = await Promise.all(
    toolCalls.map(async (tc) => {
      const toolFn = toolMap[tc.name];              // 根据工具名找到对应的工具函数
      const result = await toolFn.invoke(tc.args);  // 执行工具，传入模型生成的参数
      return new ToolMessage({                      // 包装成 ToolMessage 返回给模型
        content: typeof result === "string" ? result : JSON.stringify(result),
        tool_call_id: tc.id!,                       // 必须带上 tool_call_id，模型靠它匹配调用和结果
      });
    })
  );

  return { messages: results };
}

// ========== 4. 定义边（路由逻辑）==========
// 路由函数：返回下一个节点的名字，或 END 表示结束
// function shouldContinue(state: typeof AgentState.State) {
//   const lastMessage = state.messages.at(-1) as AIMessage;
//   if (lastMessage.tool_calls?.length) {
//     return "tools";   // 模型想调工具 → 走 tools 节点
//   }
//   return END;          // 没有工具调用 → 结束
// }
// 加保险丝
function shouldContinue(state: typeof AgentState.State) {
  if (state.turnCount >= MAX_TURNS) {
    console.log(`\n⚠️ 达到最大轮次 ${MAX_TURNS}，强制停止`);
    return END;
  }
  const lastMessage = state.messages.at(-1) as AIMessage;
  return lastMessage.tool_calls?.length ? "tools" : END;
}

// ========== 5. 组装并运行 ==========
const graph = new StateGraph(AgentState)  // 用状态定义初始化图
  .addNode("agent", callModel)            // 注册节点：名字 + 处理函数
  .addNode("tools", callTools)
  .addEdge(START, "agent")                // 固定边：图启动后第一个走 agent 节点
  .addConditionalEdges(
    "agent",          // 从哪个节点出发
    shouldContinue,   // 路由函数：返回下一个节点的名字（或 END）
    {                 // 路由映射：路由函数的返回值 → 实际节点名
      tools: "tools",
      [END]: END,
    }
  )
  .addEdge("tools", "agent")             // 固定边：tools 执行完回到 agent
  .compile();                             // 编译成可执行的图

async function main() {
//   const result = await graph.invoke({
//     messages: [{ role: "user", content: "搜索一下 LangGraph，然后写个笔记总结" }],
//   });
//   console.log("\n最终回复:", result.messages.at(-1)?.content);
// 把最后的 invoke 部分替换成：
const stream = await graph.stream(
  { messages: [{ role: "user", content: "搜索一下 LangGraph，然后写个笔记总结" }] },
  { streamMode: "messages" }  
  // "updates" 模式：每个节点执行完推送一次状态变更
  // "messages" 模式：逐 token 推送模型输出
);

// 每个 chunk 的 key 是节点名，value 是该节点返回的状态更新
for await (const chunk of stream) {
  const nodeName = Object.keys(chunk)[0];
  const update = chunk[nodeName];

  if (nodeName === "agent") {
    const msg = update.messages[0] as AIMessage;
    if (msg.tool_calls?.length) {
      console.log(`\n🔧 Agent 决定调用工具: ${msg.tool_calls.map((tc: any) => tc.name).join(", ")}`);
    } else {
      console.log(`\n💬 Agent 最终回复: ${msg.content}`);
    }
  }

  if (nodeName === "tools") {
    for (const msg of update.messages) {
      console.log(`📦 工具返回: ${msg.content}`);
    }
  }
}

}
main().catch(console.error);
