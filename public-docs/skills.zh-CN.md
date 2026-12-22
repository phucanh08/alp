---
title: Agent 技能
description: 安装并使用 Alp 内置的编排技能，用于任务委派、交接、委员会规划和获取第二意见。
nav: Agent 技能
---

# Agent 技能 {#agent-skills}

Agent 技能为你的编程 Agent 提供可复用的指令，用于委派、任务交接和独立审查。你也可以不安装技能，直接用自然语言要求执行这些[编排工作流](/docs/orchestration)。

| 技能             | 用途                                               |
| ---------------- | -------------------------------------------------- |
| `/alp`           | 查阅如何管理 Agent、工作区、定时任务和 heartbeat。 |
| `/alp-handoff`   | 把任务及其上下文移交给另一个 Agent。               |
| `/alp-committee` | 对一个难题获取两份独立分析。                       |
| `/alp-advisor`   | 对你当前的工作获取第二意见。                       |

内置技能与 Alp 的[内置工具](/docs/mcp#built-in-alp-tools)及 [Agent 配置](/docs/agent-profiles#guide-delegation-with-notes)配合使用。

## 安装 {#installation}

在运行 Agent 的主机上通过以下任一方式安装技能：

- **在 Alp 中**：打开 **设置 → 主机 → 工具与提示词 → Alp skills**，选择要在该主机上安装的技能。
- **在终端中**：在运行 Agent 的机器上执行 `npx skills add getpaseo/paseo`。

你可以在同一张 **Alp skills** 设置卡片中更新或卸载技能。每次 daemon 启动时，主机会自动刷新已选择安装的 Alp 技能。

## `/alp`：Alp 参考 {#alp-alp-reference}

其他技能所依赖的基础参考。它指导 Agent 在委派前先检查你的 [Agent 配置及其说明](/docs/agent-profiles#guide-delegation-with-notes)，再通过[内置 Alp 工具](/docs/mcp)应用选定的启动设置。如果没有合适的配置，它会引导 Agent 检查可用的 Provider 和模型，并告诉你采用了哪个备选方案。

> /alp 告诉我如何在工作区中创建一个使用 worktree 隔离的 Agent

## `/alp-handoff`：任务移交 {#alp-handoff-task-handoff}

带着一份结构化简报移交当前任务，包含相关文件、进展、决策、约束和验收标准。该技能在选择接收方 Agent 前会先查看你的 Agent 配置，或者使用你指定的配置。

> /alp-handoff 把认证修复移交给一个实现 Agent，让它在自己的 worktree 中进行

接收方 Agent 会获得继续工作所需的上下文。如果接收方 Agent 需要独立编辑文件，请要求使用单独的 worktree。

## `/alp-committee`：委员会规划 {#alp-committee-committee-planning}

让两个 Agent 独立分析一个难题。该技能会查看适合规划和分析的配置说明，并尽可能选择不同的 Provider 系列。

> /alp-committee 为什么 websocket 连接在高负载下会断开？

委员会成员只返回分析，不编辑文件。主 Agent 会综合它们的方案、实现修复，并把 diff 发回去审查。

## `/alp-advisor`：顾问 {#alp-advisor-advisor}

就某个设计、diff 或问题征求另一个 Agent 的判断。该技能会选择说明与任务相符的配置，或使用你指定的配置。

> /alp-advisor 这份迁移计划我有没有遗漏什么？

顾问只返回第二意见，不编辑文件。
