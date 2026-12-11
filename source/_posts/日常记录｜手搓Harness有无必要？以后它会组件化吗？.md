---
title: 日常记录｜手搓Harness有无必要？以后它会组件化吗？
date: 2026-12-11 14:33:04
categories:
  - 日常记录
tags:
  - 日常
  - harness
---
今天跟GPT聊起来手搓Harness，忽然想起来，DeepSeek已经开源了DSH（DeepSeek Harness，一个插件化的Agent运行时，目前还处于Developer Preview阶段）。
我们打算搓的是Agent Evaluation Harness，主要解决如何控制实验条件、采集执行证据、判断Agent是否正确可靠，以及量化不同模型和策略之间的差异。
DSH主要解决的是如何构建、组织、扩展和运行Agent。

二者有交集，虽然不多，主要在Session/Trace这一层：Runtime记下来的执行轨迹，正好是评测要采的证据。

至于说Runtime Harness，我们之前已经手搓过一部分了，项目之前的Agent Loop、状态机、Evidence Gate、人工审批、持久化恢复、工具权限控制，都属于这一层。
这次准备做的是给现有的Agent再套一层实验与评测壳子。

这时候有个问题，DSH这边主要处理的是Agent运行与治理的层面，也就是近似Runtime Harness的层面。那么假设我没有搓项目的Runtime Harness部分，我能不能把现有项目接入DSH，然后再找社区在DSH上面开发的评测插件来做评测呢？比如，Agent Runtime层接入DSH，评测层用社区的dsh-eval或者dsh-eval-harness之类的？
（不过DSH目前更偏向本地/编码类的Agent，主场是文件系统、终端、浏览器和headless job，能不能直接当业务系统的服务端Runtime，本身还得打个问号。）

那么下一个问题来了，如果Runtime和Eval都能被拆成脚手架，我们这种原生开发、集成到现有系统里的Harness，还值得做吗？
咱们先聊一下两种路径。

路径A（框架驱动）：
1. Eval Plugin / Runner（通用实验与判分）
2. DSH Runtime（Loop / Tool / Session）
3. 业务接口（API / MCP / Tools）
4. 业务系统（DB / MQ / Redis）

路径B（系统驱动）：
1. Eval Harness（实验控制 + 独立判定）
2. 测试能力（跨层采集、故障注入、业务事实验证）
3. 被测系统：
   - Agent Runtime（Planner / Loop）
   - 业务治理层（Gate / Handler / Worker）
   - 基础设施（DB / MQ / Redis）

路径A和路径B并无高下之分，区别只在于领域能力需要谁来建设，以及建设成本谁来承担。

举个例子：之前Baseline验收的时候出现了这么一个Bug：
> 商户回调提前抵达 -> Inbox标记为IGNORED -> accepted完成登记 -> 相同回调再次抵达 -> 被判定为DUPLICATE -> 有效Evidence始终为0

这个Bug里模型一步都没做错，是业务系统在回调乱序的情况下把自己卡死了。

如果通用评测器没有做专门的领域建设，可能会看到：
> 模型正确选择工具
> 工具调用格式正确
> 商户接口调用成功
> 未发生模型越权
> 评测结果：PASS

如果我们针对真实业务状态设计评测器，会检查：
> 模型行为合法
> 签名验证通过
> 有效Evidence为0，未被正确恢复
> Inbox状态阻断后续处理
> Case未达到预期状态
> 评测结果：FAIL

注意，这个例子对比的其实不是A和B，而是「有没有领域Oracle」。路径A如果在Eval层自己补上业务判定（比如AgentCore就支持用Lambda写自定义代码评测器），一样能抓到这个Bug，只不过这部分活儿还是得自己干。

所以路径A和B不是对立的，B到A比较理想的演化是：
> Native Eval Harness（针对特定系统建立可运行、可信的评测闭环）
> Extract Eval Core（抽离Runner、Case Contract、Trace、Metric、Report、实验配置）
> Pluggable Eval Infrastructure（Eval Core通过Adapter对接不同Runtime，领域Oracle以插件形式留在业务侧）

那么问题来了，企业本身呢？会选路径A还是路径B呢？各自的适用场景是啥？
不知道（笑）。

但是可以推理一下。
Maybe几种可能：
1. 采购评测平台（不自建）。比如做内部知识助手、小规模Agent POC、FAQ、RAG、销售辅助之类的。
2. 框架原生Eval（路径A）。比如在DSH、LangGraph、Strands等Runtime旁边建设Eval SDK或者Runner。场景比如：新建Agent产品、多工具调用与Agent协作、Coding Agent、需要比较模型/Prompt/Tool策略的研发团队等。
3. 原生业务集成（路径B）。评测基础设施直接对接既有业务系统，拥有领域Fixture、Oracle、故障注入和独立验证能力。场景比如：供应链调度、企业内部审批和自动执行、保险理赔、支付、退款、订单等。
4. 混合型（A+B）。比如同时使用通用Eval Core、不同Runtime Adapter、业务领域Oracle、企业级Trace与审计平台、CI/CD回归门禁等。场景比如：多个业务部门部署Agent，多模型、多Runtime，混合云和私有化部署，对安全、审计和可靠性有严格要求。

目前企业实际在往哪里走呢？不知道。但有几个信号可以观察：
1. Microsoft Foundry：同时支持模拟对话上的Agent评测、已有生产对话评测、历史Trace评测，还能对线上流量做持续评测。也就是从上线前测试一直覆盖到上线后监控。
2. Amazon Bedrock AgentCore Evaluations：提供On-demand Evaluation和Online Evaluation，既可以做CI/CD回归，也可以采样生产流量；支持内置评测器和自定义评测器（包括用Lambda写的代码评测器）。
3. LangSmith：同时支持离线数据集评测和生产Trace在线评测，将开发阶段和生产监控连接起来。

还有一个信号可以看下。
AWS在Agent评测架构材料里提到：生产环境通常结合两种采集方式：
1. Framework-level instrumentation：捕获Agent的标准执行轨迹。
2. Application-level instrumentation：补充客户ID、交易引用、策略版本等业务信息。

也就是说，至少平台厂商已经在往「通用Runtime观测 + 业务层观测」的方向走了，而且默认业务层那一半得由用户自己补。

回到开头的问题：手搓有没有必要？如果你做的是强业务状态的系统，有必要，因为通用的壳子看不见业务真相；以后它会组件化吗？大概率会，但组件化的是Runner、Trace和观测底座，真正决定评测可信度的领域Oracle，永远得自己长在业务里。
