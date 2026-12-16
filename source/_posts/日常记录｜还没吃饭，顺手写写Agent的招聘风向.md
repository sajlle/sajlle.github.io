---
title: 日常记录｜还没吃饭，顺手写写Agent的招聘风向
date: 2026-12-16 12:19:56
categories:
  - 日常记录
tags:
  - 招聘
  - Agent
---
### 上半年和下半年招聘风向差别

这周风向看了下，企业开始明确招聘：
- 专门做 Agent Harness 的工程师
- 专门做 Agent Eval 的工程师
- 专门做 Agent 稳定性和风险治理的工程师
- 专门做大模型调用网关和流量治理的后端工程师

Agent 已经不只是一个新应用方向，而是在逐渐形成自己的工程基础设施岗位体系。

跟上半年的招聘风向差别不小。
上半年我投简历，会调用 API，写 Prompt，接 RAG，配置 Tool，大概就能把自己包装成 Agent 工程师卖出去。
现在一个人简历如果写：
```markdown
- 熟悉 OpenAI API
- 熟悉 Prompt Engineering
- 使用 LangChain
- 做过 RAG
- 熟悉 Function Calling
```
然后宣称自己是 Agent 工程师，大概越来越难以说服面试官了。

### JD 关键词的变化

上半年招聘 JD 反复提及的关键词有：
- RAG / 知识库
- 生产级软件工程
- Tool Calling / MCP
- 多 Agent / 工作流编排
- Eval / 可观测性
- 安全与治理

关键词虽然当时也都在，但实际面试里只要能说出名词、跑过 Demo 就够了。到了现在，招聘要求明显细化了：

| 维度 | 上半年 | 现在 |
| --- | --- | --- |
| API | 接入模型服务 | 多模型路由、网关、配额、流式调用 |
| Tool | Function Calling | 权限、幂等、副作用、执行恢复 |
| Workflow | LangGraph、Multi-Agent | Agent Loop、Checkpoint、Durable Execution |
| Eval | 成功率和准确率 | Judge Calibration、Trajectory Eval、Holdout |
| Observability | 日志、Tracing | Failure Attribution、Trace Replay、SLO |
| Security | Prompt Injection | 间接注入、沙箱、最小权限、审计 |
| 项目经验 | 做过 Agent Demo | 故障复现、回归证据、线上指标 |

也就是上半年只需要知道技术名词，年底需要知道怎么解决名词背后的工程问题。

### 几个明显升级点

#### 1. 从接通模型，升级到负责执行系统

上半年，一个典型的 Agent 应用开发者可能需要：
```text
用户请求
  ↓
LLM API
  ↓
RAG
  ↓
Tool Calling
  ↓
返回结果
```

年底，Harness 岗位已经要求（关于 Harness 本身，前几天我也写过一篇 {% post_link 日常记录｜手搓Harness有无必要？以后它会组件化吗？ %}）：
```text
任务创建
  ↓
状态管理
  ↓
Agent Loop
  ↓
Context / Memory
  ↓
Tool 权限检查
  ↓
执行与副作用控制
  ↓
Checkpoint / Retry
  ↓
结果验证
  ↓
Trace / Eval
```

比如腾讯的 Harness Engineer 招聘，已经明确要求：
- Agent Loop 调度
- Tool / Skill 注册
- 长任务状态持久化
- Checkpoint 恢复
- 沙箱和权限
- 全链路 Span
- 离线 Benchmark、在线 A/B
- Trace 回放和失败样本最小复现

这已经是一个完整的基础设施研发岗位。

#### 2. 从测试 Agent，升级到测试评测体系本身

以前只需要讲：
> 我的 Agent 在测试集上成功率 90%

现在需要继续回答：
- 测试集是不是有代表性？
- Judge 是不是有系统性偏差？
- 是否存在测试集过拟合？
- 线上 Bad Case 能不能回流？
- 修复前后的差异是否具备统计意义？
- 是否有独立的 Holdout 集？

这些更接近实验设计、统计推断和软件质量工程的交叉领域。

#### 3. 从功能正确，升级到生产风险可控

12 月 8 日更新的蚂蚁国际稳定性工程师岗位，可以拎出来讲。
它要求：
- Agent 行为监控
- 异常监测与攻防
- 混沌工程
- 故障演练
- SLO / SLA
- 根因分析
- 自动化自愈
- 风险回归验证

这说明已经有企业不满足于 Agent 能完成任务，而是要有人能负责它运行时的风险。

### Agent 岗的能力分界线在哪？

大概是越接近企业必须承担的生产责任，越容易形成长期、难以替代的技术价值。

Agent 岗可以划分成下面几个：
- API 集成开发（API、Prompt、RAG、工作流），特点是快速交付应用
- Agent 应用工程（Tool、Context、Memory、业务集成），特点是负责业务功能
- Agent Runtime（状态、执行、恢复、权限），特点是负责执行的基础设施
- Agent Eval（评测、归因、回放、统计验证），特点是负责质量证明
- Agent Reliability（SLO、安全、故障治理、自愈），特点是负责生产风险
- Agent Infra（沙箱、调度、推理、资源隔离），特点是负责底层平台

这些能力里，API 集成可以逐渐被 SDK、平台和自动化工具标准化。

但是企业不会因为有了一个 SDK，就自动解决：
- 重复退款
- 状态漂移
- Agent 越权
- 长任务中断
- 评测失真
- 线上故障归因

那这就意味着 API 集成岗位一定会消失吗？其实也未必。
它仍然有市场，尤其是中小企业的 AI 应用、行业交付、内部效率工具等等。

但是可能会出现分化：
- 一些企业需要大量快速集成开发者
- 一些企业开始建立专业的 Runtime、Eval、Reliability 团队

两类岗位的能力要求、薪资空间，以及后续发展路径，差距可能会越来越大。

### 既然如此，哪些岗位值得挪？怎么挪？

#### 1. 什么岗位最值得进入？

我想，大概是模型能力越强，企业越愿意部署 AI，岗位本身反而越来越重要的岗。

具体来说，就是先问：
> 模型越强，这个岗位越会怎样？

第一种，模型越强，完成这个岗位任务的成本越来越低。
比如：Prompt 编写、简单的 Skill 编写、API 接入、基础 RAG 组装、简单代码生成、模板化工作流等等。
这类吃不到模型能力增长的红利，反而容易被替代。

第二种，模型越强，应用规模越大，管理、验证和治理的需求越大。
比如：Agent Eval、Runtime / Harness、AI Reliability / AgentOps、AI Security、AI Infra、企业级 AI 系统工程。
这类与模型互补，能吃到模型能力增长的红利。

第三种，跟模型没关系。比如传统硬件驱动、底层网络运维，或者强线下流程的岗位。这类替代风险未必高，但也吃不到 AI 扩张的红利。

所以总结一下，就是：AI 采用率增长时，工作量也增长；模型能力增长时，岗位专业价值不容易同步下降。

#### 2. 怎么挪？

把能力分层 + 分场景。

比如从 Java 分布式挪到 Agent 开发，可以这么组合：

- **核心技术底座**：Java + Distributed Systems + Database + MQ + Runtime
- **主要专业能力**：Harness + Durable Execution + Tool Safety + Recovery
- **差异化能力**：Eval + Trajectory + Failure Attribution + Judge Calibration
- **业务场景**：Transaction Safety + Financial Agent + Diagnostic Agent + AgentOps（资金和交易场景出错代价能量化、对正确性要求最高，最能体现 Runtime 和 Eval 的价值）

起步的时候不用一下子全铺开，从现有项目里加一层 Trace 和 Eval 做起，把底座和业务先串起来就行。

这套组合的好处是什么呢？
1. 模型进步，可以用更强的模型提升系统能力
2. 模型再强也会出错，部署越多，出错代价越大，Runtime、Eval 和 Reliability 能力越重要
3. 企业增加 Agent 部署，系统集成和治理经验更有价值

落到岗位上怎么聚焦、怎么选择长期职业主线，大致可以分成三档：

| 档位 | 方向 | 说明 |
| --- | --- | --- |
| 第一档（优先当长期主线） | Agent Eval / Quality System、Runtime / Harness / Platform、Reliability / AgentOps | 直接承接执行、质量证明和生产风险，和模型能力互补 |
| 第二档（值得看） | AI Security / Governance、AI Infra / Model Gateway、FDE（Forward Deployed Engineer，驻场客户侧做深度交付的工程师） | 长期有壁垒；FDE 值得看，但得避开交付深度低的 |
| 不建议当长期主线 | 普通 Agent 应用组装、独立 Skill 编写、Prompt Engineer | 容易被工具和更强的模型压缩空间，风险较高 |

归根结底，挑方向前还是先问自己那一句：模型越强，这个岗位越会怎样？
