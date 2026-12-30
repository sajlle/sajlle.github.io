---
title: BugFix｜Agent 宕机了，明明一次都没调，为什么还不敢重试？
date: 2026-12-29 08:35:10
categories:
  - [BugFix]
  - [技术手记]
tags:
  - Agent Runtime
  - Spring 事务
  - MySQL
  - 幂等
  - 集成测试
---

## TL;DR

- 我等着处理退款异常的 Agent 把派发时间写进 MySQL。事务刚提交，Handler 还没进，我就把 Java 进程给停了。回执 0 张。重启，0 张。再重启，还是 0 张。谁要是好心帮我调了一次，这条测试就挂了。
- 我把停进程的地方往下挪了几行。这回 Handler 都跟我说办成了。重启以后，两笔进了同一个地方，等人来查。
- 有一笔我连进程都没停。Handler 说办成了，我把记结果那笔事务给回滚了。行，那转人工吧。转人工那笔我也给回滚了。
- 还有一笔，重启的时候我去查了下库。事情办成了，任务失败了。我让它再跑一遍，任务也办成了。失败原因还在。

## 上一篇最后那句话，我想删个字

{% post_link BugFix｜我把-instance_id-改了个名字，Flyway-怎么还给我报了个-PASS？ 上一篇 %}最后，我在 MySQL 里翻到了这么个时间。

```text
command_dispatch_started_at
2026-12-02 06:25:39.419166
```

又去数了数 Handler 给我留的回执。

```text
calls=0
```

我说，那我把进程拉起来，让它**再**调一次？

哎，都 0 次了，哪儿来的「再」啊？

这回调了才是头一回。

我去翻了一下当时写的测试，想看看我是怎么拦着它，连头一回都没让它调的。

我在那份测试报告里搜 `calls=0`，从 `419166` 那儿往上翻。

翻到一笔 `71005`，时间尾巴上是 `762968`。

这笔先放一放。待会儿我还得回来找它。

再往上翻，`71004`。

```text
DISPATCH-IT pid=25002 case=71004 stage=handler-entry DispatchDatabase[caseStatus=EXECUTING, version=0, stopReason=null, recommendation=APPROVED, work=PROCESSING, action=DISPATCHING, actionId=5, marker=2026-12-02 06:25:25.553879, response=null, actionError=null, workError=null, audits=null, calls=0]
```

太长了。留头尾。

```text
case=71004    stage=handler-entry    calls=0
```

……

**这都进来了，怎么也是 0？**

而且时间也不对。上篇最后那笔，尾巴上是 `419166`。这笔是 `553879`。

行，先别急着重启。看看我这个 `0` 是在哪儿数的。

## 这行日志，谁打的？

`DispatchWorkerProcess.java`，我给这次实验写的 Handler。摘中间几行。

```java
var observed = DispatchDatabase.read(probe.observer(), command.caseId());
probe.note("handler-entry", observed);
// No uniqueness constraint: a second invocation would produce a second receipt.
assertThat(probe.observer().update("""
        INSERT INTO dispatch_test_receipt(case_id,action_id,logical_key,observed_marker,result_ref)
        VALUES (?,?,?,?,?)
        """, command.caseId(), observed.actionId(), command.idempotencyKey(),
        observed.marker(), "test-confirmed")).isOne();
observed.assertDispatched("PROCESSING", 0);
return new ResolutionHandlerResult(ResolutionHandlerResult.Status.CONFIRMED, "test-confirmed");
```

我进来，先去查了个数。

```sql
(SELECT COUNT(*) FROM dispatch_test_receipt WHERE case_id=c.id)
```

打出来。

**然后**，我才往刚才数的那张表里插了一条。

哈哈哈哈哈。

你看，下面还有一句 `assertDispatched("PROCESSING", 0)`，都插完了，还敢断言是 0。

我拿去断言的 `observed`，第一行就查回来了。中间也没让它再去一趟。

所以这篇文章里有个地方我得先交代清楚。

我把这个数起名叫 `calls`。它数得着的是**这笔 Case 到刚才那个查询为止，实验里的 Handler 留下了几张回执**。至于 Java 那个方法，脚迈进来没有，光问这个数还真问不出来。

这回知道 `71004` 进来了，倒是有个挺充分的理由。

那行 `handler-entry` 就是它自己站在里头打的（笑）。

再往下翻，同一个进程，同一笔。

```text
pid=25002    case=71004    stage=handler-entry                     calls=0
pid=25002    case=71004    stage=handler-returned-before-result    calls=1
```

两行都只摘了这几项。

那上篇末尾那笔呢？

```text
pid=25055    case=71003    stage=committed-before-handler          calls=0
```

一个 `committed-before-handler`，一个 `handler-returned-before-result`。名字起得倒挺明白。

可别光看我给它俩起的名字。

## 先说好，没给谁退两次钱

写到这儿，我回头看了眼这篇的选题。

> Agent 刚准备执行退款就宕机了，重启之后到底要不要再执行一次？

幸好我去翻了下准备数据那段 SQL。

```sql
INSERT INTO tb_refund(id,refund_no,order_id,refund_amount,status,status_v2,user_id,paid_amount)
VALUES (?,?,?,1000,2,'SUCCESS',?,1000)
```

……我还没让它干活儿呢，退款已经成功了。

九月份写 Agent V0 的时候，写过一篇特别短的，{% post_link BugFix｜AgentV0Bug：REFUND-INSTANCE-USED-CONFLICT很诱人，但没证据就不去实现 REFUND_INSTANCE_USED_CONFLICT 很诱人，但没证据就不去实现 %}。

退款成功了，券也核销了。到底是退款冻结之前用的，还是退款之后用的？库里留的东西不够我断的。那篇写了两句话就收工了。

这一回，还是这种退款异常。轮到 V1，我把前面那段快进了一下。假设处理建议已经批过了。现在该把这件事交给一个能办它的程序去办了。

这个程序，下面叫它 Handler。

给几张表认个脸。拿 `71004` 来说，刚给它准备好活儿，还没人领的时候。

| 我想问的 | 项目里叫它 | 这一笔 |
|---|---|---|
| 哪桩事儿，办到哪儿了 | Case | `71004`，`EXECUTING` |
| 批的是哪个建议 | Recommendation | 也叫 `71004`，`APPROVED` |
| 队列里等着人领的是什么活儿 | Work | `EXECUTE_RESOLUTION`，`PENDING` |
| 这回执行，留下什么记录了 | Action | 还没有 |

俩 `71004` 是我准备数据的时候图省事儿，给的同一个数。

CouponFlow 就是我拿来练 Agent 的那个券系统。给它做第二版基线（Baseline V2）的时候，这组隔离实验编了个号，叫 R07。

订单、券、退款、风险记录都是我自己摆的。拿项目里的诊断服务去查这批数据，算出当时的事实指纹，连同 `APPROVED` 的建议一块儿备好。再走项目里的队列服务，把 Work 放进去。

所以别看我写了句「批过了」，这次新加的六条测试里，我上来就把批准后的样子给它了。没在前头坐个人点六回同意，也没找模型给我出六回主意。

至于我给它批了个什么建议……

```java
public boolean supports(String type) { return type.equals("TEST_RESOLUTION"); }
```

批了个测试用的。

那一版，我在 `src/main` 里顺着 `DeterministicResolutionHandler` 找，找到了接口，找到了挑 Handler 的代码。没找着一个替我出去办这件事的实现。挑不着合适的，原来就会走 `NO_SAFE_DETERMINISTIC_HANDLER` 转人工。

所以这次我专门给它配了上面那个。要不然别说宕机了，走都走不到我要停的地方。上面那个 `SUCCESS` 是我准备的退款状态，`test-confirmed` 是这个替身回给我的处理结果。两码事儿。没调真实退款渠道。

MySQL 8.0.46、Spring 事务、Worker 领活儿、办完了改哪几张表，走的都是项目里那套。外头替我办事的这一家，干的最要紧的一件事儿，就是往 `dispatch_test_receipt` 里插一行。

这张表跟业务表住在同一个测试库，方便我查。Handler 自己另拿连接，自动提交。后头我这边写执行结果的事务回滚了，它那行也得在。

我还得防着自己干一件前几篇一直劝人家干的事儿。

**千万别给这张测试回执表的幂等键加唯一索引。**

## 我这回巴不得它给我插出两条来

给你看下 `71004` 留的那张，原日志摘出来换个行。

```text
seq=4
action_id=5
logical_key=agent-resolution:71004:71004
observed_marker=2026-12-02T06:25:25.553879
result_ref=test-confirmed
recorded_at=2026-12-02T06:25:25.603076
```

`seq` 自增，`logical_key` 允许重复。

还记得前头插完了回执，我还敢断言是 0 的那一句吗？

```java
observed.assertDispatched("PROCESSING", 0);
```

假设第一张回执已经交上去了，Work 还在 `PROCESSING`，Action 还在 `DISPATCHING`。我拿同一份命令，又进了一回这个 Handler。

这回进门先数，`observed` 里带回来个 1。

往下走，插第二张回执。

再往下走……

拿着进门查回来的那个 1，断言它是 0。

……挂了。

挂就挂。第二张回执已经单独提交了。

**好歹让我知道你来过两回啊。**

这是我顺着代码往下走的。`71004` 实际只留了上面那一张。

假如写回执的时候也给我做个「已经有了就算了」，我这边调了两次，回来光数回执，表里就一行。

行，没有重复调用。

……这句话谁敢签字？

业务上我当然希望对面认这个键。现在我想查的是，**我这头到底有没有把同一件事又递过去一回**。特意留着这个口子，有第二张我得看得见。

我自己存 Action 的那张表倒是早早就给加上了。V48，摘两个唯一键。

```sql
UNIQUE KEY `uk_agent_action_logical` (`case_id`, `action_type`, `requirement_key`, `requirement_revision`),
UNIQUE KEY `uk_agent_action_idempotency` (`idempotency_key`),
```

前一个，`71004`、`EXECUTE_RESOLUTION`、`APPROVED_RESOLUTION`、第 1 轮复核，合起来认一条 Action。后一个，认刚才回执里那串。

```java
.setIdempotencyKey("agent-resolution:" + caseId + ":" + recommendation.getId())
```

可我要是查出 `id=5` 这条 Action，拿着它的键，调两回 `handler.execute` 呢？

你猜这两回加起来，往 Action 表里插了几条？

一条都没插。那俩唯一键连面都没露。

下面看实际跑的。

## 这俩进程，我是怎么停的

`ResolutionExecutionService.execute`，我把前面挑 Handler 那一截先折起来。只看这回找着了 Handler，它也能正常返回确认结果的那条路。

```java
ResolutionDispatchContext dispatch = persistence.beginDispatch(caseId);
if (dispatch.alreadyDispatched()) {
    return resultUnknown(caseId, dispatch.actionId(),
            "PROCESS_RESTARTED_AFTER_DISPATCH_BOUNDARY");
}
ResolutionHandlerResult result;
// 这里省掉了 try 和两段 catch
result = handler.execute(dispatch.command());
if (result.status() == ResolutionHandlerResult.Status.CONFIRMED) {
    return persistence.confirmed(caseId, dispatch.actionId(), result.resultReference());
}
```

我要停的地方，一个在 `beginDispatch` 刚回来，一个在 `confirmed` 还没进去。

```text
persistence.beginDispatch(caseId)
                 ↓
          71003 到这儿
                 ↓
handler.execute(dispatch.command())
                 ↓
          71004 到这儿
                 ↓
persistence.confirmed(...)
```

头一个地方，给 `beginDispatch` 挂了个 `@AfterReturning`。进了测试切面，先检查这会儿还有没有 Spring 事务，再让它退。

```java
if (probe.window() == Window.AFTER_MARKER) {
    assertThat(TransactionSynchronizationManager.isActualTransactionActive()).isFalse();
    probe.crash("committed-before-handler");
}
```

第二个地方，给 `confirmed` 挂了个 `@Before`。

```java
if (probe.window() == Window.AFTER_HANDLER) probe.crash("handler-returned-before-result");
```

`crash` 里倒也没几行。

```java
void crash(String stage) {
    note(stage, DispatchDatabase.read(observer, id));
    Runtime.getRuntime().halt(CRASH_EXIT);
}
```

`CRASH_EXIT` 我填了个 73。

{% post_link BugFix｜Redis-扣了库存，数据库却什么都没有 第四篇 %}里有回是我在外头等着，等 Redis 扣完库存，从外头给它杀了。

这回倒好，自己查完库，自己打完日志。`note` 里还特意来了一句 `System.out.flush()`。出来，自己动手。

为什么费这个劲儿，专门给 Worker 起个子 JVM？我在 Handler 里抛个异常不行吗？

刚才被我省掉的有这么几行。

```java
} catch (RuntimeException unknown) {
    return resultUnknown(caseId, dispatch.actionId(),
            failureReason(unknown.getClass().getSimpleName(), unknown));
}
```

我给它扔个 `IllegalStateException`，它还有空问我叫什么名字，取一下 `getSimpleName()`，接着往下走转人工的流程。

我想看的是，**后头这些代码一行都来不及跑，下一回起来怎么办。**

所以用的 [Java 21 的 Runtime.halt](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/lang/Runtime.html#halt(int))。它直接终止这个 JVM，连正常关机时那几个钩子也不等了。

这句要跟跑 JUnit 的写在同一个进程里，我这篇估计得改个题目。

《我的测试跑到一半，怎么连测了几条都不知道了》。

父进程留着，MySQL 容器也留着。父进程最多等 75 秒，核对孩子退出的码，还得在它留下来的日志里找着指定的那一行。然后自己另连进去查一遍。

```text
DISPATCH-IT child case=71004 window=AFTER_HANDLER pid=25002 exit=73
DISPATCH-IT child case=71003 window=AFTER_MARKER pid=25055 exit=73
```

这两行中间隔了不少别的日志。没贴反，这轮确实是 `71004` 先跑。我下面按代码里谁先谁后讲。

## 就差这么一行

每一笔都是老进程退了，新的还没起，父进程进去查。我把两回 `stage=parent-after-crash` 的读数并排放。12 月 2 号，时间只抄时分秒和后头六位。

| 查的东西 | `71003` | `71004` |
|---|---|---|
| Case | `EXECUTING` | `EXECUTING` |
| Case 版本 | 0 | 0 |
| 停下来的原因 | `null` | `null` |
| 建议 | `APPROVED` | `APPROVED` |
| Work | `PROCESSING` | `PROCESSING` |
| Action | `DISPATCHING` | `DISPATCHING` |
| Action ID | 7 | 5 |
| `command_dispatch_started_at` | `06:25:39.419166` | `06:25:25.553879` |
| `response_snapshot` | `null` | `null` |
| Action 错误码 | `null` | `null` |
| Work 最后一条错误 | `null` | `null` |
| Case 流转审计 | `null` | `null` |
| 测试回执数 | **0** | **1** |

写这篇的时候，我拿这两行日志做了个小动作。

最后一行先捂上。这是我测试的时候给 Handler 加的表，项目里的恢复代码又不查它。

Action ID 不管是 7 还是 5，只问有没有。时间也一样，留着它有没有值。两笔各有各的编号和时间，我想知道有哪一笔少写了哪一项。

剩下这些字段，逐个对了一遍。

一个都没差。

我倒是能说，`06:25:25` 那笔办了，`06:25:39` 那笔没办。

那我要怎么写这个 `if` 呢？

```java
// 这几行是我现编的（笑）
if (action.getId() == 7) {
    // 这个我认识，它没办过
}
```

哈哈哈哈哈。

我还真知道 7 没办过。测试停在哪一行是我挑的，停下来以后我还跑去人家那儿查了账。

**我知道的这两件事，重启起来接班的那个 Worker，一件都不知道。**

顺便再看一眼 `71004` 那张回执。

```text
observed_marker=2026-12-02T06:25:25.553879
recorded_at=2026-12-02T06:25:25.603076
```

我在 Action 表里写了个时间。等我跑到 Handler 里，换条连接，居然能把那个时间原样抄到回执上。

我当时花了不少工夫，就是想让这事儿千万别靠「居然」。

## Mapper 都告诉我改了一行了

咱们把刚才的 `beginDispatch` 翻开。

它在另一个 Bean 里，叫 `ResolutionExecutionPersistenceService`。方法上有个 `@Transactional`。

检查过 Case 还在执行、建议确实批过了，也没查到这轮已经有的 Action，开始给它建一条。初始状态 `PENDING`，尝试次数填 0。

```java
if (actionMapper.insertIgnore(action) != 1) {
    throw new AgentCaseConcurrencyException(caseId);
}
if (actionMapper.markCommandDispatchStarted(action.getId(), now) != 1) {
    throw new IllegalStateException("Could not persist command dispatch boundary");
}
```

第二句对应的 SQL。

```sql
UPDATE tb_agent_case_action
SET command_dispatch_started_at = #{now},
    action_status = 'DISPATCHING',
    attempt_count = attempt_count + 1,
    started_at = COALESCE(started_at, #{now}),
    updated_at = #{now}
WHERE id = #{id}
  AND action_status = 'PENDING'
  AND command_dispatch_started_at IS NULL
```

这儿我还发现个挺有意思的数。

要是嫌我那张回执表是多加的，想在 Action 上找个现成的数，`attempt_count`，看着特别合适吧？

照上面这两句 SQL，`71003` 刚插进去是 0，写时间的时候就给它加到 1 了。Handler 还有好几行才轮得着呢。

这列是我现在顺着代码算的。前头那张实测表里，压根儿没查它。

时间也一样。`now` 是 Java 里 `LocalDateTime.now(clock)` 取的，取完还得去插 Action。后头六位写得再细，也没细到能告诉我对面几点几分收到了。

那这个时间究竟管什么用？

再往前挪一个地方。

`71002`。这次不退进程。我就等 `markCommandDispatchStarted` 这句 Mapper 跑完，赶在 `beginDispatch` 那个事务提交之前，停下来查两遍。

怕我自己说是两条连接，查了半天查的是同一条，SQL 最后还带了一句 `CONNECTION_ID()`。

| 12 月 2 号，`71002` | 跟着事务查 | 另拿连接查 |
|---|---|---|
| MySQL 连接号 | 62 | 73 |
| Work | `PROCESSING` | `PROCESSING` |
| Action ID | 2 | `null` |
| Action | `DISPATCHING` | `null` |
| 派发时间 | `06:25:14.306083` | `null` |
| 回执数 | 0 | 0 |

右边那个 73 是 MySQL 给我的。这回我没杀人家（笑）。

注意右边第三行。

我原先只惦记着去看时间那一列是空的还是有值的。

**人家连这条 Action 都没查着。**

前头那个 `INSERT` 和后头这个 `UPDATE` 在同一个事务里。自己连刚写的六位小数都读得出来，另一条连接这时候做[普通的一致性读](https://dev.mysql.com/doc/refman/8.0/en/innodb-consistent-read.html)，两句的结果都还看不见。

查的时候我拿 Work 和 Case 连着，Action 用的 `LEFT JOIN`，所以还能给我留这么一排 `null`。

查完我扔了个异常。

```java
throw new IllegalStateException("test fault before dispatch commit");
```

这回让它该回滚回滚，该收尾收尾。孩子自己跑完，退出码 0。父进程拿 74 号连接再查。

```text
caseStatus=FAILED
stopReason=ENGINE_FAILURE
recommendation=APPROVED
work=TERMINAL_FAILED
actionId=null
marker=null
audits=ENGINE_FAILED/EXECUTION_FAILED_BEFORE_DISPATCH
calls=0
```

这也是 0。

它连派发那笔事务都没交上去。Action 没了，Work 还在，前面领这份活儿的事儿也没跟它一块儿回滚。这个故障在这里按执行前失败收了尾。

写到这儿，我又回去看了一眼，刚才 `71002` 停下来查两遍库的地方，我挂了个什么。

`@AfterReturning`。

哎？前头 `71003` 退进程的地方，不也是 `@AfterReturning` 吗？

我把两处的断言挪到了一块儿。

```java
// 71002，markCommandDispatchStarted 回来
assertThat(TransactionSynchronizationManager.isActualTransactionActive()).isTrue();

// 71003，beginDispatch 回来
assertThat(TransactionSynchronizationManager.isActualTransactionActive()).isFalse();
```

一个非得有事务。一个非得没事务。

……

**到底是谁 Returning 了啊？**

`71002`，Mapper 回来了。外头那个 `beginDispatch` 还等着看它到底改了几行呢。

`71003`，等的是 `beginDispatch`。我这测试切面标了 `@Order(0)`，在这条调用链上包在 Spring 事务拦截器外头。往回走，轮到我这句 `@AfterReturning`，里头连事务都交完了。

等 Mapper 回来，我扔个异常，刚才那两句 SQL 一块儿回滚了。

等 `beginDispatch` 回来，我连进程都给它停了，那行还在。

那要是我在外面把 `execute` 整个包上一个大事务呢？先把 Action 写了，请人家办事，办完连结果一块儿交。少交一次，多好。

我把上面那张表往下续两行试试。**从这儿往下是我推的。**

1. 62 号连接改完了，事务还没交。我拿着自己读出来的 `06:25:14.306083` 出去办了事。人家把回执留了。
2. 这时候我这头的进程没了。MySQL 把我没提交的那笔回滚了。下一位进来，查到的倒跟 73 号刚才看见的一样，连条 Action 都没有。

这下我连「上回可能已经出去办过了」都没地儿写了。

现在这个项目里，Worker 的 `process`、编排这几步的 `execute`，外头都没套这个事务。调另一个 Bean 的 `beginDispatch`，经过 Spring 的事务代理。走到这里才开这笔事务，正常提交，回到调用它的地方，才往下调 Handler。

方法上没写 `REQUIRES_NEW`。用的就是默认的 [REQUIRED](https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative/tx-propagation.html)。外头真给它加一层事务，它倒是很乐意跟人家合用。光看这一个方法头上有没有 `@Transactional`，我还不敢说它回来就一定交了。

所以我在 Handler 入口放了两道检查。

```java
assertThat(TransactionSynchronizationManager.isActualTransactionActive()).isFalse();
```

这会儿我这条线程上，没带着 Spring 的事务。

再让它自己换条连接去看，能不能看见 `DISPATCHING`，能不能读到那个时间。

`71001`，没捣乱，让它从头办到尾的那笔。Handler 进来的时候，39 号连接看见了 `06:25:10.053674`。等父进程去查，这一笔就留了一张回执。上头那个 `observed_marker`，抄的也是它。

前面 `71004` 那个 `553879` 也是这么抄回来的。

所以刚才问，那个时间究竟管什么用？

在我这回验的这条调用链上，写派发时间那笔事务没交成，这一趟就走不到 Handler 那儿。

交成了呢？

这中间有那么一小会儿，挺别扭的。

**我写得结结实实的。它还没出去。**

`71003` 就停在这儿。换一笔，`71004`，我把停的地方往下挪了几行，人家连回执都开好了。

这下我知道这个时间是写给谁看的了。

写给下一回起来接班的那个我看的。

**上回我可能已经去过了啊。**

## 好了，现在可以重启了

上篇最后一句话里，前半句我干了。

```text
DISPATCH-IT child case=71003 window=AFTER_MARKER pid=25055 exit=73
DISPATCH-IT child case=71003 window=NORMAL pid=25094 exit=0
DISPATCH-IT child case=71003 window=NORMAL pid=25098 exit=0
```

还干了两回。这里把父进程记的三次退出拎出来了。

中间那个 `25094` 起来，Spring Boot 发 `ApplicationReadyEvent`，项目里有个 `AgentStartupRecovery` 听着。那时的版本，恢复 Work 的 SQL 是这么写的。

```sql
UPDATE tb_agent_resume_work
SET status = 'FAILED',
    available_at = #{now},
    last_error = 'PROCESS_INTERRUPTED',
    updated_at = #{now}
WHERE status = 'PROCESSING'
```

最后那个 `WHERE` 真就这么长。先帮我记一下。

`25094` 准备好以后，我在它干活儿前插了一句读库。

```java
probe.note("worker-ready", DispatchDatabase.read(probe.observer(), id));
worker.poll();
```

启动恢复是它自己跑的。哪一刻去队列里拿活儿，是我在测试里调的这句 `poll()`。这组没在一旁掐着表等定时任务。

两笔都查。

| Case | 老进程退出以后 | 新进程 | 还没调 `poll`，Work 就已经是 | `last_error` |
|---|---|---|---|---|
| `71003` | `PROCESSING` | 25094 | `FAILED` | `PROCESS_INTERRUPTED` |
| `71004` | `PROCESSING` | 25009 | `FAILED` | `PROCESS_INTERRUPTED` |

哎，失败了，还拿得到吗？

```sql
WHERE status IN ('PENDING', 'FAILED')
  AND available_at <= CURRENT_TIMESTAMP(6)
```

拿得到。`listDue` 里就点名要这俩。时间到了，领到手，Work 又能进 `PROCESSING`。

我第一次顺着这个 `switch` 往下看的时候，心想，这不还是给它调了吗？

```java
case EXECUTE_RESOLUTION -> resolutionService.execute(work.getCaseId());
```

再往下跟。

```java
AgentCaseActionRecord existing = persistence.findExistingExecutionAction(
        caseId, agentCase.getReviewRound());
if (existing != null) {
    if (existing.getCommandDispatchStartedAt() != null) {
        return resultUnknown(caseId, existing.getId(),
                "PROCESS_RESTARTED_AFTER_DISPATCH_BOUNDARY");
    }
    throw new IllegalStateException("Existing resolution action is not dispatchable");
}
```

`execute`。

```java
result = handler.execute(dispatch.command());
```

……还有一个 `execute`。

**上头那个进得去，下头那个轮不着了。**

哎，那前头那个 `dispatch.alreadyDispatched()` 呢？我记得我在那儿也拦了一回啊。

我顺着 `findExistingExecutionAction` 点进去，里头调了个 `actionMapper.getLogical`。

再点进 `beginDispatch`。

……又是你。

头一回，取完 Case 就查这轮的 Action。没查着，才往下查交易事实、比指纹、找 Handler。等这几件事忙活完，进了 `beginDispatch` 那笔事务，要给它建 Action 了，再查一回。

假如头一回没查着，第二回查着了，派发时间也有了，`beginDispatch` 就给我带个 `true` 回来。

`dispatch.alreadyDispatched()` 读的就是带回来那个值。没为了找这条 Action 再查第三回。

那 `71003` 重启以后，拦在哪儿了？

**头一回。**

Action 7，派发时间 `06:25:39.419166`。照着刚才那段代码往下走，连 Handler 都还没挑，就 `return` 了。

顺带着，真查着一条 Action 却没看见时间，代码也没让它顺手再发一回。看最后那个 `throw`。

这个 `return` 我也得展开给你看看。

```java
private AgentCaseRecord resultUnknown(Long caseId, Long actionId, String reason) {
    throw new ResolutionResultUnknownException(caseId, actionId, reason);
}
```

……写了个 `return`，没打算回来。

这个异常继承了 `IllegalStateException`，在 Worker 的 `isPermanent` 里就能对上。

```java
if (isPermanent(failure) || currentAttempt >= properties.getWorkerMaxAttempts()) {
    stopPermanently(work, error);
} else {
    // 省掉安排重试的分支
}
```

Worker 接住它，按永久失败那条路去收尾。到 `AgentWorkTerminalFailureService.close`，再进持久化服务。那边也有个叫 `resultUnknown` 的方法，这回才真去改库。

我把父进程在 `25094`、`25009` 跑完以后查的结果摆一块儿。

| 查的东西 | `71003` | `71004` |
|---|---|---|
| Case | `MANUAL` | `MANUAL` |
| Case 版本 | 1 | 1 |
| `stop_reason` | `EXECUTION_RESULT_UNKNOWN` | `EXECUTION_RESULT_UNKNOWN` |
| 建议 | `HANDOFF_REQUIRED` | `HANDOFF_REQUIRED` |
| Action | `RESULT_UNKNOWN` | `RESULT_UNKNOWN` |
| 结果快照 | `null` | `null` |
| Work | `TERMINAL_FAILED` | `TERMINAL_FAILED` |
| 回执数 | **0** | **1** |

两边各自的 Action ID 和派发时间，跟各自退出前的对得上。流转审计各留了一笔，`HANDOFF_REQUIRED/EXECUTION_RESULT_UNKNOWN`。Work 上那条错误也从 `PROCESS_INTERRUPTED` 换成了下面这句。

```text
ResolutionResultUnknownException: PROCESS_RESTARTED_AFTER_DISPATCH_BOUNDARY
```

再各起一回，父进程把查回来的整份 `DispatchDatabase` 跟上一份比，得相等。`71003` 还是 0，`71004` 还是 1。

所以你问我「重启以后，又执行了一遍吗」，我得问一句，你说的是哪个 `execute`？

## 那俩都进人工了，万一转人工也没转成呢？

其实前面那两笔，重启以后走到 `close`，我就能给它添点乱。

不过都已经决定要添乱了……

**我想多添一次。**

开头往上翻，翻到一半让我给搁在那儿的那笔，还记得吗？也摘几项。

```text
pid=25027    case=71005    stage=handler-entry
marker=2026-12-02 06:25:31.762968    calls=0
```

`762968`。它进门数出来也是 0。

这次让 Handler 好好办，写回执，返回 `CONFIRMED`。

然后让 `confirmed` 真进事务，去改 Action，`markCompleted` 那句 SQL 跑完。

210 号连接在事务里读到的，摘几项。

```text
stage=result-write-before-rollback
action=COMPLETED
response={"resultReference": "test-confirmed"}
recommendation=APPROVED
caseStatus=EXECUTING
work=PROCESSING
calls=1
```

刚把结果写上。还没轮到改建议、改 Case。

我给它扔了第一个异常。

```java
throw new IllegalStateException("test failure persisting confirmed result");
```

确认结果这笔事务回滚。Worker 去收尾。

刚才说的 `close`，这回得展开了。方法上有 `@Transactional`，只摘跟这笔有关的几行。

```java
// EXECUTE_RESOLUTION 进了这个分支
resolutionPersistence.closeTerminalFailure(work.getCaseId(), error);

// 分支走完，最后还有这个
if (workMapper.markTerminal(work.getId(), error, LocalDateTime.now(clock)) != 1) {
    throw new IllegalStateException("Claimed Agent work could not be marked TERMINAL_FAILED");
}
```

这次持久化服务进去一查，Case 还在 `EXECUTING`，这轮 Action 的派发时间还在。

行，结果不明，交给人。

等最后这个 `markTerminal` 把 Work 也改完了，事务先别交。

我又把刚才那招搬过来了。

| `71005` | 事务里面，连接 210 | 事务外面，连接 223 |
|---|---|---|
| Case | `MANUAL` | `EXECUTING` |
| Case 版本 | 1 | 0 |
| 建议 | `HANDOFF_REQUIRED` | `APPROVED` |
| Action | `RESULT_UNKNOWN` | `DISPATCHING` |
| Work | `TERMINAL_FAILED` | `PROCESSING` |
| 移交审计 | 1 条 | 没有 |
| 刚才那个 `test-confirmed` 还在 Action 上吗 | 不在 | 不在 |
| 派发时间 | `06:25:31.762968` | `06:25:31.762968` |
| Handler 回执 | 1 条 | 1 条 |

左边又是 210。别把上面两段接成一个事务。前面那笔已经回滚了，后面这笔是 Worker 接住异常，另找 `close` 开的。连接号倒是又给了我同一个。

这么看，已经转给人了是吧？

```java
throw new IllegalStateException("test fault after terminal work update");
```

……现在没有了。

给它添了两回乱以后，孩子正常退出来。父进程再去查，我以为这回好写了，照着刚才右边那一列抄一遍就完事儿了。

抄到 Work 那儿，不对。

```text
work=FAILED
workError=TERMINAL_CLOSURE_FAILED: IllegalStateException: test fault after terminal work update
```

右边明明是 `PROCESSING`。

我去看了眼 `stopPermanently`。

```java
try {
    terminalFailureService.close(work, error);
} catch (RuntimeException closeFailure) {
    String closeError = safeError(closeFailure);
    LocalDateTime now = LocalDateTime.now(clock);
    int rescheduled = workMapper.markFailed(work.getId(),
            "TERMINAL_CLOSURE_FAILED: " + closeError,
            now.plus(retryDelay(work.getAttemptCount())), now);
    // 后面打日志，return
}
```

我还挺喜欢这个变量名的。

`stopPermanently` 里有个 `rescheduled`。

前头那一整笔转人工的写入都撤回去了，连流转审计也没留。回到外头，调度器又单独给 Work 写了笔 `FAILED`，让它还有机会再来。

我原来怕的就是忙活半天，事情没记下来，转给谁也没记下来，倒先把提醒我回来干活儿的那份任务给办结了。

这一笔我让它写成过 `COMPLETED`，也让它写成过 `RESULT_UNKNOWN`，还亲眼查着过。

**前两回我看见的时候，两回都还没提交。**

下一回不捣乱了。父进程读回来，还是 Action 6，还是刚才那个 `762968`。这回 Case 真到 `MANUAL` 了，Work 到 `TERMINAL_FAILED`，移交审计 1 条。

前头那两个状态，最后留在 Action 上的是哪个？

我把它跟 Handler 留的那张回执摆一块儿。各摘几项。

```text
actionId=6    action=RESULT_UNKNOWN    response=null
seq=5         action_id=6              result_ref=test-confirmed
```

我又回去看了一眼 Handler 当时回我的。

```java
return new ResolutionHandlerResult(ResolutionHandlerResult.Status.CONFIRMED, "test-confirmed");
```

……

**人家跟我说了办成了。**

**我也听见了。**

**我没记住。**

人家倒是记住了。回执还在，就这一张，5 号。

## 这回，等我记住了再停

`71006`。还是那个 `confirmed`，这次等它整个儿从事务代理里出来。

下一步轮到 Worker，把 Work 标成 `DONE`。

```text
DISPATCH-IT child case=71006 window=AFTER_RESULT pid=24995 exit=73
```

（笑）

| `71006` | 父进程查，孩子刚退 | 24997 起来，还没 `poll` | 跑完再查 |
|---|---|---|---|
| Case | `RESOLVED` | `RESOLVED` | `RESOLVED` |
| 建议 | `EXECUTED` | `EXECUTED` | `EXECUTED` |
| Action | `COMPLETED` | `COMPLETED` | `COMPLETED` |
| Work | `PROCESSING` | `FAILED` | `DONE` |
| Work 最后一条错误 | `null` | `PROCESS_INTERRUPTED` | `PROCESS_INTERRUPTED` |
| 确认审计 | 1 条 | 1 条 | 1 条 |
| 回执数 | 1 | 1 | 1 |

你看，刚起来那一列，事儿都办完了，任务还失败了。

这回两个 `execute`，能走到哪个？

我一开始也往下翻，想看它查到 Action 上已有结果会怎么处理。

翻过头了。

```java
if (!isApplicable(work)) {
    workMapper.markDone(work.getId(), LocalDateTime.now(clock));
    return;
}
```

这几行还在那个 `switch` 上头。`isApplicable` 里查的是 Case。

```java
case EXECUTE_RESOLUTION -> agentCase.getStatus() == AgentCaseStatus.EXECUTING;
```

`RESOLVED`。

俩都轮不着。

最后那个 `PROCESS_INTERRUPTED` 呢？我特意去翻了下这一版的 `markDone`。

```sql
UPDATE tb_agent_resume_work
SET status = 'DONE', finished_at = #{now}, updated_at = #{now}
WHERE id = #{id} AND status = 'PROCESSING'
```

它没管 `last_error`。

我这要是写个统计，数一数还有几份活儿没干完，图方便写句 `WHERE last_error IS NOT NULL`，`71006` 又得来上班了。

## 我就不能问问外头吗？

可以啊。

我这篇前头不就在问嘛。问得还挺方便，业务表底下多写个子查询就问着了。

那是因为外头那家也是我开的，跟我用一个 MySQL，回执表叫什么、哪一步算它办了，我都知道。

要是真给我一个能拿 `agent-resolution:71004:71004` 去查的地方，我倒想先问清几件小事儿。

比方说，我去查，对方说，没查到。

是这件事没办过，还是那边已经收下了，等办完了才能查到？我拿原来那个键再递一遍，上一回还在办，它认不认这是同一件事？隔两天再递呢？

这几个问题，我那张测试表一个都没替人家答。

你要是有对面认的幂等键、有能核到这笔事儿的结果，当然可以照你俩约好的规矩查、补记，或者在允许的条件下重试。光我这头生成一个挺长的字符串，后头这些本事不会跟着一块儿长出来。

就拿前面这两笔，假设我见着没结果的都补调一回，`71003` 倒是头一回了，`71004` 那边可就得给同一件事开第二张回执了。

反过来，见着有派发时间的都给它记成功，`71003` 连门都没进。

现在两笔都得找人。拿 `71003` 来说，明明没人办过，也得有人去核。转给人以后能查着什么、多久能查着，这几条测试没往人工核查那头走。

## 这次实际测到了哪儿

翻记录的时候，我在完整回归里找 `71003`，还以为自己找错了。

```text
2026-12-02 06:28:21.544432
```

咦，我上篇那六位数呢？

我把 `ResolutionDispatchRecoveryIT` 的几份测试报告都翻了出来。`71003`，父进程在旧进程退出以后读到的派发时间，按轮次放在这儿。

| 12 月 2 号 | `71003` 的派发时间 | `71003` 回执，重启前后 | `71004` 回执，重启前后 |
|---|---|---|---|
| 测试设施改好以后 | `06:23:44.688756` | 0 → 0 | 1 → 1 |
| 最后那轮专项 | `06:25:39.419166` | 0 → 0 | 1 → 1 |
| 完整 `clean verify` | `06:28:21.544432` | 0 → 0 | 1 → 1 |

每回准备数据，都从 `approved(71003)` 来。

上篇末尾那行，跟这篇前头贴的连接号、进程号、时间、回执，都是中间那轮。写这篇我重新对了归档里的 XML，没重新起这几个进程。

对着对着，我又回去看了一眼前面那句我现编的 `if (action.getId() == 7)`。

中间那轮是 7。猜猜另外两轮的 `71003`，Action ID 各是多少？

**7，7。**

`71004` 呢？三回全是 5。

……我这个胡说八道的 `if`，单拿表里这两笔考它，连考三回，一回都难不倒它。

表里第一行也已经是第三回跑专项了。

第一回，新增六条，六个 Error。

```text
Field 'pay_channel' doesn't have a default value
```

我给测试订单少填东西了。

补齐了，第二回，六个 Failure。

```text
No MethodInvocation found
```

我为了让应用在我挑的地方出事儿，挂了个测试切面。顺序还排到 Spring 的 `ExposeInvocationInterceptor` 前头去了。

……应用还没来得及出我要它出的事儿，我先出事儿了。

调好测试切面的顺序，第三回过了。又把迁移版本顺序、Spring 代理这些检查补上，跑了最后那轮专项。

| 当时验的 | Surefire | Failsafe | 合起来 |
|---|---|---|---|
| 连同原来的 Agent 相关测试跑专项 | 15/15 | 25/25 | 40/40 |
| 当时无过滤的完整回归 | 456/456 | 104/104 | 560/560 |

新加的 6 条进程和事务测试都过了。专项那 25 条里有它们，全量那 104 条里也有。别再给我加 6 啊。

六个测试方法，怎么有 `71007`？

第六个测试方法里，测完 `71006`，我又递了**另一笔**已经批好的事儿进去。`71007` 拿到的是 Action 4，正常办完，自己留了张回执。回头再查 `71006`，跟刚才一样。

总不能把 Handler 给关了，然后跟我说，你看，一次都没多调（笑）。

再交代一下当时的条件。一个应用实例，一个活跃 Worker，父进程不跟它抢。MySQL 从 V1 跑到当时的 V50。测试里给了 `worker-max-attempts=1`，`worker-retry-delay=0s`。

所以前面说这个异常对得上 `isPermanent`，是去读了代码。这轮就算撞上个能重试的异常，头一回也到次数上限了。光看它这回直接去收尾，分不出来它是走了 `||` 左边还是右边。

默认要等多久、两个人同时来抢、数据库也一块儿掉了，都没拿这组数作答。

R07 那次提交 `a140a90`，我又看了一眼。

```text
DispatchDatabase.java
DispatchWorkerProcess.java
ResolutionDispatchRecoveryIT.java
```

三个文件，全在 `src/test` 底下。

写了这么长一篇 BugFix，最后我修了两个测试里的毛病。前面这套不敢再调的逻辑，拿来验的时候就有了。

## 面试的时候要是问到这个

> 我把同一条执行链分别停在派发标记已提交、Handler 还没进，和 Handler 已返回、本地结果还没写这两个地方。我让独立的子 JVM 在指定位置自己调 `Runtime.halt`，父进程另连 MySQL 查状态。两边都有标记、都没结果，只有测试替身的回执能看出一边是 0 次，一边是 1 次。重启可以重新领任务，不能据此重发命令。这两个窗口都按结果未知转人工。如果结果事务已提交，就只补任务收尾。我还让收尾事务自己回滚了一回，检查任务仍能重排，原来的回执没多一张。这几个窗口里防住了重复派发，代价是可能一次都没办，不能承诺恰好执行一次。

## 收束

写到最后，我想起第四篇里我给自己出的那道题。

挡住下一行，问对账任务，库存该不该退。

这回我也想挡两个数。就在这两个测试方法里，一人摘一句。

```java
crashAndRecover(71003, AFTER_MARKER, "committed-before-handler", 0);
crashAndRecover(71004, AFTER_HANDLER, "handler-returned-before-result", 1);
```

这俩测试，进了同一个方法。最后那个参数叫 `calls`。

重启之前，我让它查。

```java
interrupted.assertDispatched("PROCESSING", calls);
```

重启以后，我又让它查。

```java
closed.assertUnknown(calls);
```

拿 `71004` 来说，我把传进来的数代进去，读了一遍。

```java
closed.assertUnknown(1);
```

都知道是 1 了，还 `Unknown` 啊？

嗯。

**那个 1，是我从测试方法门口一路带进来的。**

括号里问那张回执表，括号外头问 Agent。

接班的那个 Worker，哪儿看得见我给测试方法传了个几。

所以我想删掉的那个「再」字，放在 `71003` 那儿，多了。

挪到 `71004` 那儿……

**哎，这个字我可不敢删。**

---

前面有一句 SQL，我说先帮我记一下。

```sql
WHERE status = 'PROCESSING'
```

四天以后，做下一组实验，还是派发时间已经提交了，Handler 还没进去。

这回我让 A 在那儿等一等，起来了一个 B。

B 一起来，我就去查了下 A 手里那份活儿。摘几项。

```text
case=74002    claimCount=1    work=FAILED
workError=PROCESS_INTERRUPTED    calls=0
```

哎？

**这回我没杀 A 啊。**
