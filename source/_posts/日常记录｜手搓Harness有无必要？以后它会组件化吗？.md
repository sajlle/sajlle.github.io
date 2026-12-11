---
title: 日常记录｜手搓Harness有无必要？以后它会组件化吗？
date: 2026-12-11 14:33:04
categories:
  - 日常记录
tags:
  - 日常
---
今天跟GPT聊起来手搓Harness，忽然想起来，DeepSeek已经有开源的DSH（DeepSeek 开源的 Agent 运行时框架 DSH）了。
我们打算搓的是Agent Evaluation Harness，主要解决如何控制实验条件、采集执行证据、判断 Agent 是否正确可靠，以及量化不同模型和策略之间的差异。
DSH主要解决的是如何构建、组织、扩展和运行 Agent。

二者有交集，虽然不多。

至于说Runtime Harness，我们之前已经手搓过一部份了，项目之前的Agent Loop，状态机，Evidence Gate，人工审批，持久化恢复，工具权限控制，都属于这一层。
这次准备做的是给现有的Agent再套一层实验与评测壳子。

这时候有个问题，DSH这边主要处理的是Agent运行与治理的层面，也就是近似Runtime Harness的层面，那么假设我没有搓项目的Runtime Harness部分，我能不能把现有项目接入DSH，然后再找社区这边在DSH上面开发的评测框架来做评测呢？比如，Agent Runtime层接入DSH，评测层用社区的dsh-eval或者dsh-eval-harness之类的？

那么下一个问题来了，如果Runtime和Eval都能被拆成脚手架，我们这种原生开发的Harness集成到现有系统，还值得做吗？
咱们先聊一下两种路径。

路径A（框架驱动）：
1. Eval Plugin/ Runner（通用实验与判分）
2. DSH Runtime（Loop/Tool/Session)
3. 业务接口（API/MCP/Tools)
4. 业务系统（DB/MQ/Redis)

路径B(系统驱动)：
1. Eval Harness（实验控制+独立判定）
2. 测试系统(跨层采集，故障注入，业务事实验证)
	- Agent Runtime(Planner/Loop)
  - 业务治理层（Gate/Handler/Worker)
  - 基础设施（DB/MQ/Redis)

路径A和路径B并无高下之分，区别只在于领域能力需要谁来建设，以及建设成本谁来承担。

举个例子：之前Baseline验收的时候出现了这么一个Bug：
> 商户回调提前抵达 -> Inbox标记为IGNORED -> accepted完成登记 -> 相同回调再次抵达 -> 被判定为DUPLICATE -> 有效Evidence始终为0

如果通用评测器没有做专门的领域建设，可能会看到：
> 模型正确选择工具
> 工具调用格式正确
> 商户接口调用成功
> 未发生模型越权
> 评测结果：PASS

如果我们针对真实业务状态设计评测器，会检查
> 模型行为合法
> 签名验证通过
> Evidence未正确恢复
> Inbox状态阻断后续处理
> Case未达到预期状态
> 评测结果：FAIL

所以路线A和B不是对立的，B到A的演化比较理想的状态是：
> Native Eval Harness（针对特定系统建立可运行，可信的评测闭环）
> Extract Eval Core (抽离Runner, Case Contract, Trace, Metric, Report, 实验配置)
> Pluggable Eval Infrastructure （抽成通用Eval Core，不依赖具体业务与Runtime）

那么问题来了，企业本身呢？会选路线A还是路线B呢？这两种路线的适用场景分别是啥？
不知道。（笑）。

但是可以推理一下。
Maybe 几种可能：
1. 采购评测平台。比如做内部知识助手，小规模Agent POC，FAQ，RAG，销售辅助之类的。
2. 框架原生Eval。比如在DSH，LangGraph，Strands等Runtime旁边建设Eval SDK或者Runner。场景比如：新建Agent产品，多工具调用与Agent协作，Coding Agent，需要比较模型，Prompt, Tool策略的研发团队等。
3. 原生业务集成。比如评测基础设施直接对接既有业务系统，拥有领域Fixture, Oracle, 故障注入和独立验证能力。场景比如：供应链调度，企业内部审批和自动执行，保险理赔，支付，退款，订单等。
4. 混合型。比如：同时使用通用Eval Core，不同Runtime Adapter, 业务领域Oracle, 企业级Trace与审计平台，CI/CD回归门禁等。场景比如：多个业务部门部署Agent，多模型，多Runtime，混合云和私有化部署，对安全，审计，和可靠性有严格要求。

目前企业实际在往哪里走呢？不知道。但有几个信号可以观察：
1. Microsoft Foundry：同时支持模拟数据上的 Agent 全对话评测、已有生产对话评测、历史 Trace 评测。也就是从上线前测试一直覆盖到上线后监控。
2. Amazon Bedrock AgentCore Evaluations：提供 On-demand Evaluation 和 Online Evaluation，既可以做 CI/CD 回归，也可以采样生产流量；支持内置评测器和自定义代码评测器。
3. LangSmith：同时支持离线数据集评测和生产 Trace 在线评测，将开发阶段和生产监控连接起来。

从这几个头部云厂商的动向看，行业其实正在向第 4 种（混合型）收敛——一边把离线评测和在线 Trace 打通，一边把框架层和业务层拆开采集。

还有一个信号可以看下。
AWS在Agent评测架构材料里提到：生产环境通常结合两种采集方式：
1. Framework-level instrumentation：捕获 Agent 的标准执行轨迹。
2. Application-level instrumentation：补充客户 ID、交易引用、策略版本等业务信息。

也就是说，已经有企业朝着「通用Runtime 观测 + 业务层观测」的方向走了。

回到开头的问题：手搓有没有必要？如果你做的是强业务状态的系统，有必要，因为通用的壳子看不见业务真相；以后它会组件化吗？大概率会，但组件化的是 Runner、Trace 和观测底座，真正决定评测可信度的领域 Oracle，永远得自己长在业务里。


