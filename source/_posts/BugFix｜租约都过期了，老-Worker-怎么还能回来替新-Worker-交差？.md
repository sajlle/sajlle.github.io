---
title: BugFix｜租约都过期了，老 Worker 怎么还能回来替新 Worker 交差？
date: 2026-12-30 09:43:04
categories:
  - [BugFix]
  - [技术手记]
tags:
  - Agent Runtime
  - MySQL
  - 并发
  - Spring 事务
  - 集成测试
---

## TL;DR

- 上篇最后，我把 A 留在那儿，起来了个 B。B 还没领活儿，就把 A 手里那份给我改失败了。我在测试里记下这个失败，放 A 走。又收到了一个一模一样的失败。
- 另外一笔，我特意等到 B 把活儿领到手，再放 A 走。A 替 B 办了个完工。我拿那行记录的结束时间减了一下开始时间，`-16.618` 毫秒。
- 改完我又试了两回。一回，十分钟的租约，没到十分钟就让人家接手了。还有一回，两秒钟的租约，老 Worker 活得好好的，我也让人家接手了。

## 我那句「这回我没杀 A 啊」，底下还有东西

{% post_link BugFix｜Agent-宕机了，明明一次都没调，为什么还不敢重试？ 上一篇 %}末尾，贴了这几项。

```text
case=74002    claimCount=1    work=FAILED
workError=PROCESS_INTERRUPTED    calls=0
```

我去原来的测试报告里搜 `74002`，想把当时挂掉的那一句贴过来。

搜出来这么一坨。

```text
Multiple Failures (2 failures)
 org.opentest4j.AssertionFailedError:
expected: "PROCESSING"
 but was: "FAILED"
 java.util.concurrent.ExecutionException: org.opentest4j.AssertionFailedError:
expected: "PROCESSING"
 but was: "FAILED"
```

……

我这人写博客有个毛病。日志太长，喜欢拦腰给它截一截，前面摘两行，后头摘两行。

有时候自己都得回去看一眼，是不是哪两行抄重了。

这回没抄重。

头一个，往下跟，`WorkerLeaseOwnershipIT`，我在外头写的断言。

第二个，往下跟，`DispatchWorkerProcess.java:115`。

哎，这个 115 我认识啊。

```java
observed.assertDispatched("PROCESSING", 0);
```

**上篇那个进门先数数，插完了回执，非要说人家是 0 的 Handler。**

又翻了下这条测试最后留下来的回执。按 `case_id=74002` 挑出来，换个行。

```text
seq=9
case_id=74002
action_id=9
logical_key=agent-resolution:74002:74002
observed_marker=2026-12-06T01:15:29.401146
result_ref=test-confirmed
recorded_at=2026-12-06T01:15:29.815576
```

……怎么还有张 9 号？

先说好，`seq=9` 是这张回执的号。没给我办九回。旁边那个 Action 也叫 9，赶巧了。

上篇那个 0，数的是张数。

**可我走的时候，明明一张都没有啊。**

## 上篇我走了，A 还没走

先把这份活儿交代一下。

CouponFlow 里，处理退款异常的 Agent，有个处理建议已经批过了。该找人办了，往 MySQL 的 `tb_agent_resume_work` 放一条 `EXECUTE_RESOLUTION`。

下面管这条记录叫 Work。隔一会儿来找找有什么活儿能领、领回去干的，叫 Worker。A 和 B，一人一个。

领走了，Work 进 `PROCESSING`。要把这件事交给 Handler 去办，先在另一张表里给这次动作建一条 Action，把派发时间写上，提交。等 Handler 办完，回来记结果。最后给 Work 打个勾，`DONE`。

这回还是上篇那家 Handler。测试里我开的，干活儿就是拿自己那条连接，往测试回执表里插一行，自己提交。`calls` 数的也是这张表。没往外头退一分钱。

12 月 6 号，CouponFlow 做 Baseline V2 验收，轮到 R04。用的正好是上篇做完 R07 留下来的版本，`a140a90`。

这一组里，我在同一个 JVM 里起了两个独立的 Spring 上下文。各有各的 Worker，连同一个隔离的 MySQL 8.0.46。我在测试里挑时间调生产的 `poll()`，又另外拿连接进去查库。

上篇有一笔 `71003`，`beginDispatch` 返回，派发时间交上去了，Handler 还没进。我干了这么件事儿。

```java
Runtime.getRuntime().halt(CRASH_EXIT);
```

这篇还是在 `beginDispatch` 的 `@AfterReturning` 里。`74002` 走到这儿，换成了两句。

```java
entered.countDown();
await(proceed);
```

`entered` 和 `proceed`，俩 [CountDownLatch](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/CountDownLatch.html)，初始值各给了个 1。

头一句，跟外头说，我到了。

后一句，你不喊我，我就待在这儿。我封的那个 `await` 小方法给了 45 秒上限，等不到就让测试挂，没打算真把自己挂那儿。

我在外头收到信儿，查库，起 B，再查。中间省了打日志那句。

```java
await(gate.entered);
DispatchDatabase.read(observer, id).assertDispatched("PROCESSING", 0);
try (var b = start(id, new Gates(null, false))) {
    var afterStartup = DispatchDatabase.read(observer, id);
    // 这里打的就是上篇最后那行
    afterStartup.assertDispatched("PROCESSING", 0);
    b.getBean(AgentWorkerScheduler.class).poll();
    DispatchDatabase.read(observer, id).assertDispatched("PROCESSING", 0);
}
```

| `74002` | A 跟我说到了 | B 刚起来 |
|---|---|---|
| MySQL 连接号 | 331 | 338 |
| Work | `PROCESSING` | `FAILED` |
| Work 上的错误 | `null` | `PROCESS_INTERRUPTED` |
| Action ID | 9 | 9 |
| Action | `DISPATCHING` | `DISPATCHING` |
| 派发时间 | `01:15:29.401146` | `01:15:29.401146` |
| 回执 | 0 | 0 |

这就收到第一个 `expected: "PROCESSING"` 了。

注意我那句 `b.getBean(...).poll()` 放在哪儿。

**还差一行。**

所以这笔，B 连我给它安排的那次轮询都没赶上。

那 A 怎么又进了 Handler，还给我写了张回执？

我把刚才那个 `try` 外面一层也贴给你看。

```java
} catch (AssertionError failure) {
    startupFailure = failure;
} finally {
    gate.proceed.countDown();
}
```

……

我喊的。

哈哈哈哈哈。

A 在那儿等了半天，等到我这句 `finally`，接着往下走。341 号连接，进 Handler 的时候去看了一眼。

```text
work=FAILED    workError=PROCESS_INTERRUPTED    calls=0
```

还记得顺序吧？

先查，插回执，再拿进门查回来的那份东西做断言。

9 号回执留完了，轮到它说话。

```text
expected: "PROCESSING"
 but was: "FAILED"
```

上篇我还在那儿假设，万一真调了两回，第二张回执留下来以后，断言才挂。

这回一回就挂了。挂在逗号左边那个 `"PROCESSING"` 上，后头那个 0 还没轮着呢。

我在主线程把刚才攒着的错和 A 那边跑出来的错，一块儿收回来。

```java
final AssertionError observedFailure = startupFailure;
org.junit.jupiter.api.Assertions.assertAll(
        () -> { if (observedFailure != null) throw observedFailure; },
        () -> running.get(30, TimeUnit.SECONDS));
```

所以开头第二份上面，还套着一层 `ExecutionException`。

一份我站外头查的。一份 A 自己走进去查的。

它俩都说，谁给我改成 `FAILED` 了？

## 这句话还是我上篇特意让它跑的

`AgentStartupRecovery`，听着 Spring Boot 的 `ApplicationReadyEvent`。应用起来了，去捞上次干了一半的活儿。

上篇我光让你记了个 `WHERE`，今天连上头一块儿贴。

```sql
UPDATE tb_agent_resume_work
SET status = 'FAILED',
    available_at = #{now},
    last_error = 'PROCESS_INTERRUPTED',
    updated_at = #{now}
WHERE status = 'PROCESSING'
```

上篇，进程号 25055 的那个孩子退了，我在外头验了退出码 73，又起了个 25094。25094 起来，要是不把前头那份 `PROCESSING` 捞回来，我还专门写了断言等着它呢。

这篇，A 在 `await(proceed)`，B 起来。

给这句 SQL 看，有什么区别？

```text
PROCESSING
PROCESSING
```

我知道上回那个孩子退了，凭的是父进程手里那个退出码。

这回我知道 A 活着，凭的是它刚跟我打了声招呼，还等着我放行。

这两样，上面那个 `WHERE` 里一样都没有。

哎，那把启动的时候这句拿掉，等它到期不就完了？我这儿本来就有租约啊。

我当时的默认值，十分钟。领的时候记个 `started_at`，每轮 `poll` 开头都去看一眼，`PROCESSING` 里头，谁的 `started_at` 比现在往前推十分钟还早，给它改回 `FAILED`，让人家能再领。

这样一来，真死了的，刚领上就死，后头那位可能还得等将近十分钟。

行，假设我挺有耐心，我愿意等。

**等足了十分钟，谁告诉我 A 就死了？**

## B 这一趟，干了负十六毫秒

换一笔，`74100`。

这次 A 和 B 先都起来。启动恢复都跑完了，我才放活儿进去。省得待会儿又说是 B 起床的时候顺手给人家改了。

我在 `poll` 门口其实还留了一手。

```java
private final AtomicBoolean running = new AtomicBoolean();
```

进门还得 `running.compareAndSet(false, true)`。

有用啊。你趁 A 忙着，再去找 A，它不接。

我找 B。

它自己有一个（笑）。

也没让它俩一块儿抢第一回。这个我另外测过，`74001`，特意把俩 Worker 都拦在 `listDue` 查完的地方，等两边都查着这份活儿，才放它俩过去领。旧版这条就过了。领取次数 1，回执 1。

这回让 A 一个人先领，出去，拿到回执，连确认结果那笔事务都交了。

还差给 Work 打个勾。

```java
if (workMapper.markDone(work.getId(), LocalDateTime.now(clock)) != 1) {
    throw new IllegalStateException("Claimed Agent work could not be completed");
}
```

到 `markDone` 门口，先拦住。

外头等到 A 了。我给这条 Work 动了个手脚。测试里管这一招叫 `expire(id)`，里头就这么一句 SQL。

```sql
UPDATE tb_agent_resume_work SET started_at=UTC_TIMESTAMP(6) - INTERVAL 11 MINUTE
WHERE case_id=? AND status='PROCESSING'
```

嗯，刚说挺有耐心。

一秒钟也没等，给人家拨到十一分钟前去了。

从 `74100` 到 `74105`，我换了六个地方和办法让 A 停下来。每笔都在隔离库里给当时那条 Work 改了 `started_at`，还得检查只改了一行。没动机器时间。后头有一笔真等的，单拎出来讲。

现在喊 B 来 `poll`。

它看了一眼，过期了，给改成 `FAILED`，写上 `PROCESSING_LEASE_EXPIRED`。这一条原来就到点能领了，回收的 SQL 没动 `available_at`，这一轮接着就能把它领回来。

领完，轮到 B 站那儿别动。

我给 B 挑了个地方，叫 `CLAIMED`。领活儿已经成功，接下来要读 Case 看看这活儿还用不用干，拦在 `AgentCaseMapper.getById` 进去之前。

这时候才喊 A。

我把中间这几句测试代码贴一下。怕我嘴上说 B 没动，一看代码，我给俩人一块儿放出来了。

```java
await(next.entered);
var claimed = work(id);
assertThat(((Number) claimed.get("attempt_count")).intValue()).isEqualTo(2);
var before = DispatchDatabase.read(observer, id);
old.proceed.countDown();
oldPoll.get(20, TimeUnit.SECONDS);
var after = DispatchDatabase.read(observer, id);
```

`old` 那边是 A，`next` 是 B。`oldPoll.get` 等 A 这一趟跑完，有什么异常也从这儿往外带。

查完还要比。

```java
assertThat(work(id)).isEqualTo(claimed);
assertThat(after).isEqualTo(before);
```

B 的 `next.proceed.countDown()` 在这俩断言外头的 `finally` 里。

所以接下来这张表，最后一列出来的时候，B 都还在等我。

`work(id)`，拿独立连接查这份 Work，`SELECT *`。我从当时的 `first`、`reclaimed`、`late` 里挑几项。都在 12 月 6 号，日期先去掉，后头六位留着。

| `74100` | A 停下，动手脚之前 | B 领完 | 只放 A 回来 |
|---|---|---|---|
| Work ID | 1 | 1 | 1 |
| `status` | `PROCESSING` | `PROCESSING` | `DONE` |
| `attempt_count` | 1 | 2 | 2 |
| `started_at` | `01:15:24.398731` | `01:15:24.473124` | `01:15:24.473124` |
| `finished_at` | `null` | `null` | `01:15:24.456506` |
| `updated_at` | `01:15:24.398731` | `01:15:24.473124` | `01:15:24.456506` |

先不说谁把谁的活儿给办了。你看最后一列。

```text
开始    01:15:24.473124
结束    01:15:24.456506
```

写这篇的时候，我顺手拿下面那个减了一下上面那个。

```text
456506 - 473124 = -16618
```

**B 提前 16.618 毫秒下班了。**

你说你自己都给人家往前拨了十一分钟了，你还有脸问这个时间怎么回事？

我也是先去找的我那十一分钟。找着找着发现，哎，表里这俩时间，还真一个都没留给它。

## 我那个 `@Before`，到底有多 Before？

先找开始时间。

B 领的时候，跑了这句。原来的 Mapper XML，我把 `&lt;` 还原成小于号。

```sql
UPDATE tb_agent_resume_work
SET status = 'PROCESSING',
    attempt_count = attempt_count + 1,
    started_at = #{now},
    updated_at = #{now}
WHERE id = #{id} AND status IN ('PENDING', 'FAILED') AND available_at <= #{now}
```

我往前拨的那个 `started_at`，到这儿已经让 B 覆盖成自己的 `473124` 了。

再找结束时间。

```sql
UPDATE tb_agent_resume_work
SET status = 'DONE', finished_at = #{now}, updated_at = #{now}
WHERE id = #{id} AND status = 'PROCESSING'
```

`now`。

现在。

谁的现在啊？

我回去找我拦 A 的地方。测试切面，`@Before`，挂在 `AgentResumeWorkMapper.markDone` 上。

```java
public void beforeDone() throws InterruptedException { pause(Window.DONE); }
```

再把调用它那句贴一遍。

```java
if (workMapper.markDone(work.getId(), LocalDateTime.now(clock)) != 1) {
    throw new IllegalStateException("Claimed Agent work could not be completed");
}
```

……

我把这句拆开写一下。项目里没拆。

```java
var id = work.getId();
var now = LocalDateTime.now(clock);

// 我要调下面这个方法，俩参数得先给人家备好
int rows = workMapper.markDone(id, now);
```

我那个 `@Before`，赶在了执行 Mapper 里面那句 `UPDATE` 之前。

**没赶在 Java 算第二个参数之前。**

翻了翻 [Java 21 语言规范里方法调用那几步](https://docs.oracle.com/javase/specs/jls/se21/html/jls-15.html#jls-15.12.4.2)。以后谁问我，先算实参还是先进方法，我有例子了。还附赠一份负的工时（笑）。

所以我顺着代码跟刚才那三份读数，把顺序重新排了一遍。

```text
A 领活儿                         .398731
A 给 markDone 备了个 now         .456506
A 在 markDone 门口等我
    我把 started_at 往前拨
    B 回收，重新领，写 started_at   .473124
    B 等我
A 接着跑，把刚才备好的 .456506 写进 finished_at
```

`456506` 是从最后落库的值往回找的。没在算参数那一刻给 JVM 单独打点。更没量出来 A 在门口正好站了 16.618 毫秒。

这俩时间，一个是 B 领的时候带来的，一个是 A 站到门口之前就揣兜里的。凑到同一行，倒是挺像一份完整的上下班记录。

哎，那我给 `finished_at` 换成 MySQL 的 `UTC_TIMESTAMP(6)`，执行 SQL 那一刻再取呢？

假设这回给我取了个比 `473124` 晚的数。

工时看着可就正常了。

**B 还没动，谁给它点的 `DONE`？**

## 我明明加了条件啊

上面那句 `UPDATE`，后半截。

```sql
WHERE id = #{id} AND status = 'PROCESSING'
```

再看一眼那张表。A 走的时候 Work 几号？

1。

B 领回来，几号？

1。

什么状态？

`PROCESSING`。

俩条件都对。Mapper 老老实实给改了。

我前头还有句 `!= 1`，改不成我就抛异常。

……它偏偏就改成了。

中间经过那么多事儿，这俩条件能看见的就这么多。

```text
             id    status
A 停下        1    PROCESSING
回收          1    FAILED
B 领走        1    PROCESSING
```

这不就是以前背的那个 ABA 嘛。

我那会儿看人家讲 ABA，老有个 A 变成 B 又变回 A。写到自己这儿才发现，我给俩 Worker 起名叫 A 和 B，真是添乱（笑）。

变回去的是 Work 的状态。干活儿的人都换了。

其实这张表里一直有个数没变回去。

```text
attempt_count    1 → 2
```

我领的时候还知道给它加个 1。办完了来交差，忘了问人家是第几回领的了。

## `DONE` 就 `DONE` 呗，事情本来不就办完了？

这个问题问得挺有道理的。

`74100`，B 领完，我拿 53 号连接查。放 A 回来，再拿 54 号查。

| 查的东西 | 53 号连接 | 54 号连接 |
|---|---|---|
| Case | `RESOLVED` | `RESOLVED` |
| Action | `COMPLETED` | `COMPLETED` |
| 建议 | `EXECUTED` | `EXECUTED` |
| 回执 | 1 | 1 |
| Work | `PROCESSING` | `DONE` |

这笔确认结果在 A 停下来之前就已经交了。哪怕老老实实让 B 往下走，看见 Case 是 `RESOLVED`，按上篇那个 `isApplicable`，也是给 Work 画个勾就走。

只查最后是几张回执，Work 到没到 `DONE`，我这条测试得给它打个勾。

所以才非得让 B 在那儿多站一会儿。

再把 A 停的地方往前挪几步，换两笔。我让它回来以后，一笔扔 `RuntimeException("fixture retryable")`，一笔扔 `IllegalStateException("fixture terminal")`。都在执行处理建议的方法进去之前。

| B 已经领了第二回，还没放它走 | A 回来干了什么 | B 手里那条 Work 变成了什么 |
|---|---|---|
| `74100` | 正常回来交差 | `DONE` |
| `74101` | 临时失败 | `FAILED`，连下回几点能领都给改了 |
| `74102` | 按永久失败收尾 | `TERMINAL_FAILED` |

三笔都是我挑的停点，后两笔的异常也是我故意扔的。A 的最大尝试次数在这组里设成了 3，好让头一回那个普通的 `RuntimeException` 能走到安排重试那边。

你看，我就把 A 带回来的东西换了换。B 一句话都没说，成功、先歇会儿、以后都不用来了，全替它安排过一遍。

## 好，那我给 `WHERE` 添一句

```sql
AND attempt_count = #{generation}
```

后来还真添了。`markDone`、`markFailed`、`markTerminal`，三个地方都添了。

先假设我只改这三个地方。

再换一笔，`74105`。这回拦 A 的位置，往前挪到了上篇那行 `confirmed` 门口。

```java
if (result.status() == ResolutionHandlerResult.Status.CONFIRMED) {
    return persistence.confirmed(caseId, dispatch.actionId(), result.resultReference());
}
```

Handler 已经给了答复。A 手里拿着个 `test-confirmed`，正要回去记下来。

跟刚才一样，给它过期，B 领走，B 等着。单放 A。

下面是**原版**实际查到的。

| `74105` | 235 号连接，B 领完 | 237 号连接，A 回来以后 |
|---|---|---|
| Case | `EXECUTING` | `RESOLVED` |
| 建议 | `APPROVED` | `EXECUTED` |
| Action | `DISPATCHING` | `COMPLETED` |
| 结果 | `null` | `{"resultReference": "test-confirmed"}` |
| Case 流转审计 | 没有 | 1 条确认 |
| Work | `PROCESSING` | `DONE` |
| 回执 | 1 | 1 |

拿手把 Work 那行挡住。

上头那几行，谁让 A 改的？

上篇我还挺得意，专门做了个实验，`71006`。确认结果那笔事务提交完，我才让 Java 进程退。回来一查，事情都办好了，Work 还没打勾。

现在这两步分得可真开啊。

**我要是等到 A 来打勾的时候才问它「你第几回领的」，上头那一笔早交了。**

这句是照着事务顺序推的。我没另外做个只改三句 `WHERE` 的版本，把刚才那张表再跑一遍。

还有一笔 `74104`，停得更早。派发时间已经交了，Handler 还没进。B 领完，回执 0 张。把 A 放出来，回执 1 张，Action 也办成了。

这笔你光拦着它回来写库，连那张回执你都拦不住。

我那句 `AND`，怎么越添越往前了。

## 领的时候，给我个数

最后改的是 `5876851`。我先去看了眼这次添的迁移。

```sql
ALTER TABLE tb_agent_resume_work
    ADD COLUMN claim_owner VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD INDEX ix_agent_work_case_status (case_id, status);
```

V51。

哎，`generation` 呢？

说好的第几回领的，我连列都没给它加。

原来那个 `attempt_count` 接着用。领的时候，除了检查状态和到点没有，再加这么一截。

```sql
AND attempt_count = #{previous} AND IS_USED_LOCK(#{owner}) IS NOT NULL
```

改的地方也多了一样。

```sql
attempt_count = attempt_count + 1, claim_owner = #{owner},
```

`owner` 先放一下。

外头拿着刚才查队列时那份 Work 进来。`WorkerClaimTransactions.claim`，开个短事务，先按 Case 锁行。这个 Case 已经有人干着，或者拿着上次查出来的次数没领着，都先回去。

```java
work.lockCase(row.getCaseId());
if (work.countProcessing(row.getCaseId()) != 0 ||
        work.claim(row.getId(), row.getAttemptCount(), owner, now) != 1) return null;
```

真领着了，回去的时候带上这个。

```java
return new WorkerClaim(row.getId(), row.getCaseId(), row.getAttemptCount() + 1, owner, admission);
```

我第一眼看那个 `+ 1`，还往上翻了一下。SQL 里刚加完，怎么又加？

数据库里那一列加完了，刚才从队列里查出来、攥在我手里的那个 Java 对象可没跟着加。

| | 查出来带着几 | 领成功，库里是几 | 带走的 `generation` |
|---|---:|---:|---:|
| A | 0 | 1 | 1 |
| B | 1 | 2 | 2 |

那我干完了再去查最新的是几，省得自己带着，行不行？

行啊。

A 等了半天回来，查出了一个 2。

拿着 2 去问数据库，哎，你现在是不是 2？

……

**你看，我又给它改成功了。**

我想让它拿着来交差的，偏偏得是手里那个过了时的 1。

## 还有个 `owner`，怎么给它起了个随机名字？

上头那一列 `claim_owner`，我拿 `74100` 修完那轮的两份读数给你看下。太长了，各留个开头。

```text
A    couponflow:150b4779…
B    couponflow:cb0c9905…
```

我给每个来领活儿的实例单独开了一条 MySQL 连接。`WorkerInstanceSession` 里用的 `SimpleDriverDataSource`。这条连接自己留着，不拿去查订单，也不借完还回连接池。

```java
session = source.getConnection();
owner = "couponflow:" + UUID.randomUUID();
try (var query = session.prepareStatement("SELECT GET_LOCK(?, 0)")) {
    query.setString(1, owner);
    try (var result = query.executeQuery()) {
        if (result.next() && result.getInt(1) == 1) return owner;
    }
}
```

我要是给人讲这个，估计讲到这儿就得让人给我喊停。

两个人各起各的名字，去抢两把不同的锁。

那不谁都抢得着吗？

对啊。我还指望他俩都拿着呢。

A 拿着自己的那把，B 也拿着自己的。抢同一条 Work，靠的还是刚才那笔领取事务。至于这把锁现在归谁，去问 MySQL。

[MySQL 8.0 这几个锁函数](https://dev.mysql.com/doc/refman/8.0/en/locking-functions.html)里，我用上了这三个。拿 A 举个例子，省掉参数绑定。

| 谁问 | 问什么 | 怎么读 |
|---|---|---|
| A 的专用连接 | `GET_LOCK(?, 0)` | 回 1，拿着了 |
| A 下回还想沿用这个名字 | `IS_USED_LOCK(?) = CONNECTION_ID()` | 这条连接自己还拿着吗 |
| 来收拾上一回留下的 Work 的人 | `IS_FREE_LOCK(claim_owner) = 1` | 这把锁已经没人拿了吗 |

哎，等一下。前头领活儿那句，我怎么只写了个 `IS_USED_LOCK(#{owner}) IS NOT NULL`？

表里第二行还知道拿 `CONNECTION_ID()` 对一下呢。

`IS_USED_LOCK` 要是查着有人拿着锁，给我的是拿锁那条连接的号。`CONNECTION_ID()` 呢？

**谁来问，给谁的号。**

上头第二行，A 拿着那条专门留着的连接，问「还在我手里吗？」

到了领活儿的时候，开事务、改 Work，用的哪条？

……干活儿的那条。

我要是顺手把那个等号也抄过来，非得让这俩号一样……

**我这 Worker 第一天上班，估计一份活儿都领不着。**

这种命名锁跟着 MySQL 会话。交个事务、回滚个事务，它还在。会话结束，MySQL 会放掉它。要是得重新建连接，我给它重新起名。

所以领活儿那句 `IS NOT NULL`，也就问出来这把锁还有没有人拿着。

A 是在好好干活儿，还是坐那儿等一句 `proceed.countDown()`，你去问 MySQL，它哪儿知道啊。

所以刚才那句回收所有 `PROCESSING`，改完又长出这么一截。Mapper 里叫 `Recoverable`，转义符还原一下。

```sql
status = 'PROCESSING' AND (
    started_at < #{cutoff}
    OR (claim_owner IS NOT NULL AND IS_FREE_LOCK(claim_owner) = 1)
    OR (#{startup} AND claim_owner IS NULL)
)
```

最后一行专门照顾以前没有 `claim_owner` 的记录，启动的时候看。V50 还在跑的 Worker 也会留下没名字的活儿，所以两个版本不能混着开。

看括号里前两个条件中间那个 `OR`。

- 人还在，时间过了，能收。
- 时间没过，那条会话的锁已经空了，也能收。

到期时间这块儿，代码里拿应用的 `LocalDateTime.now(clock)` 减租期当 `cutoff`。`started_at` 严格早于它才算过期。正好相等，光凭时间这条还收不了。

启动的时候查，后头每轮 `poll` 也查。查出一条还得进事务锁住 Case，真改的时候再核对这条 Work 的领取次数和上面这几个条件。

不然刚才查着 A 过期了，我回来晚了，顺手把 B 给收了。

……今天到底还有谁没回来晚过？

## 我让 A 带着那个 1，一直带到哪儿了

带到它真要往库里写的地方。

```java
claim.run(() -> processClaim(work));
```

这段同步跑的代码里，`WorkerClaim` 用 `ThreadLocal` 把刚领到的那份东西带着，跑完 `finally` 里 `remove()`。

插哪张表呢？有时候是 Action，有时候是建议，有时候又是 Case 和流转审计。

最后在 MyBatis 的 `Executor.update` 这儿放了个 `WorkerClaimWriteGuard`。

有点绕，我拿 `74105` 那个手里攥着 `test-confirmed` 的 A 走一遍。它回来想把 Action 改成 `COMPLETED`。

A 这会儿身上还带着刚才那份 `WorkerClaim`。先看有没有 Spring 事务。

没有呢？

```java
if (!TransactionSynchronizationManager.isActualTransactionActive()) {
    throw new IllegalStateException("Worker writes require a transaction");
}
```

我还琢磨呢，没事务，待会儿那句 `FOR UPDATE` 跑完了，锁怎么办？

……连跑那一句的机会都没给。

这是我翻代码看见的。`74105` 这回有事务，接着往下拿连接。

```java
Connection connection = ((Executor) invocation.getTarget()).getTransaction().getConnection();
```

上篇我想看看事务里面跟外面是不是两回事儿，想方设法再去找一条连接。

这回我要拦着它写，**我就要它待会儿准备拿去写的这一条。**

先锁 Case。

```sql
SELECT id FROM tb_agent_case WHERE id=? FOR UPDATE
```

再找 Work。

```sql
SELECT id FROM tb_agent_resume_work
 WHERE id=? AND case_id=? AND status='PROCESSING' AND attempt_count=?
   AND claim_owner=? AND started_at >= ? AND IS_USED_LOCK(claim_owner) IS NOT NULL FOR UPDATE
```

这才轮到 A 把那个 1 掏出来。

```java
check.setInt(3, claim.generation());
check.setString(4, claim.owner());
check.setObject(5, LocalDateTime.now(clock).minus(properties.getWorkerLeaseTimeout()));
try (var row = check.executeQuery()) {
    if (!row.next()) throw new WorkerClaim.Lost(claim.workId());
}
```

B 已经领到手，库里是 2，名字也换了。A 查不着。想写的那条业务 SQL 还没轮上。

要是顺序倒过来，A 先在这个事务里把 Case 和 Work 锁住了，B 想回收，也得等它。不能 A 刚查完说「还能写」，B 从中间领走了，A 才慢吞吞去执行下一句。

这两个行锁跟着眼下这笔短事务。可别把上头那条专门拿命名锁的连接拽进来，更没让它锁着 Case 坐那儿等外头回话。

至于给任务打勾的 `markDone`，现在 Mapper 方法自己也有事务。前头这关过完，后头还留着我刚开始惦记的那个 `AND`。

```sql
UPDATE tb_agent_resume_work
SET status = 'DONE', finished_at = #{now}, updated_at = #{now}
WHERE id = #{id} AND status = 'PROCESSING' AND attempt_count = #{generation}
```

我本来想，等写到这儿，我就给你贴一行旧 Worker 的 `markDone`，返回 0。

我去找了。翻回 `74100`。修完换了个新库，Case 编号还用原来的，方便我对。上回它领的是 Work 1，这轮是 Work 2。

```text
R04 context=4 thread=pool-6-thread-1 method=AgentResumeWorkMapper.markDone(..) threw=org.mybatis.spring.MyBatisSystemException:
```

……

往下翻。

```text
### Cause: com.coupon.agent.v1.service.WorkerClaim$Lost: Worker no longer owns Work 2
```

它在前面就给我拦住了。

所以底下接着那句，日志前缀省掉。

```text
Discarded superseded Agent workId=2 generation=1
```

我还得顺着异常的 `getCause()` 往里找找，认得出来 `Lost`，让老 Worker 就走到这儿。

要不然我一看 A 的更新失败了，好心好意地再帮它给 Work 记个 `FAILED`……

`74101` 又回来了。

## 那我现在敢不敢把 B 放出来？

刚才那条 Work 2，我把 A 回来前后那几行也找出来了。

| 查的时候 | 次数 | 状态 | `started_at` | `finished_at` |
|---|---:|---|---|---|
| A 到门口 | 1 | `PROCESSING` | `07:11:30.081631` | `null` |
| B 领走，先等着 | 2 | `PROCESSING` | `07:11:30.166656` | `null` |
| A 回来，A 跑完了 | 2 | `PROCESSING` | `07:11:30.166656` | `null` |
| B 放行，B 跑完了 | 2 | `DONE` | `07:11:30.166656` | `07:11:30.208348` |

最后那行，这次是谁给它画的勾？

```text
R04 context=5 thread=pool-6-thread-2 method=AgentResumeWorkMapper.markDone(..) return=1
```

刚才报错的是 `context=4`，原来领的那一位。现在这个 5，第二回领的。

写文章的时候我又抠了下那两次 `work(id)`。就挑 B 领完、A 回来以后这两份，中间始终不放 B，把查回来的列挨个比。

原版那条 `74100`，变了三列。

```text
status
finished_at
updated_at
```

改完，同一笔，变了 0 列。

连同前头两笔扔异常的，再加上底下这三笔，六组，都是 0 列。回到当时的测试里，还得比 `DispatchDatabase` 读出来的 Case、Action、建议、审计、回执数那些东西。比完才能把 B 放出来。

再看那三笔。我特意把「A 回来了」跟「B 也跑完了」分开写。表里是 Handler 回执数。

| A 停在哪儿 | B 领完 | 只放 A | 再放 B | 最后这条 Action |
|---|---:|---:|---:|---|
| `74103`，还没进执行服务，派发标记没写 | 0 | 0 | 1 | `COMPLETED` |
| `74104`，派发标记已提交，Handler 还没进 | 0 | 0 | 0 | `RESULT_UNKNOWN` |
| `74105`，Handler 已经返回，确认结果还没写 | 1 | 1 | 1 | `RESULT_UNKNOWN` |

这儿 `74104` 中间那个 0，我得单独说一下。

A 已经过了 `beginDispatch`，我拿什么拦它去调 Handler？

```java
WorkerClaim.admitExternalCall();
try {
    result = handler.execute(dispatch.command());
    // 后面接着上篇那两段 catch
```

就在它抬脚要进门的时候，项目里又查了一遍这份 Work，次数、名字、时间、会话锁对不对得上。在测试里，我把 A 挡在这句检查之前，等 B 领完才放。A 到这儿就走不下去了。

那最后那个 0 呢？

B 一进去找着刚才 A 留下来的 Action，上头已经有 `command_dispatch_started_at` 了。

哎，上篇我让那个 Java 进程退了，重启以后不敢再调的那笔。

这回连进程都不用退。换个人来领，也不敢调。

`74105` 刚好把上篇另一笔也给凑齐了。A 拿着个 `CONFIRMED` 回来了，已经没资格往里写。B 读着那个派发时间，没读着结果。两笔都转给人。

最后我又给这六组各跑了两回启动恢复方法和 `poll`。这一段直接调的方法，没再起十二个进程。查回来的终态、领取次数、回执数都没变。

还有个地方，光靠这句检查可管不住。

我把 `74104` 里拦 A 的地方，往下挪一句试试。**这回我在纸上挪。**

刚才拦在 `admitExternalCall()` 前头。现在等它查完了，行，你还能去。先别让它进 Handler。

等租约过了，B 领走。找到派发时间，没找到结果，转人工。

好了，放 A。

A 接下来该跑哪句？

```java
result = handler.execute(dispatch.command());
```

……

**人家都已经转人工了，我这头可能才刚准备出门。**

上篇开头那个「再」字，放在这儿也得当心。B 没调。A 这一脚要是迈出去了，才是头一回。

再往后挪，假如请求已经发出去了，外头还在办，这时候也能换人。你把 Work 收回来，外头可不会跟着把请求撤回去。

这两个地方我都没停进去试。`74105` 那张回执拿到手，Handler 都已经回来了。

我写到这里，差点顺手给自己来一句「保证过期的 Worker 不会调用外部服务」。

幸好我习惯性地往上翻了两行。

## 十分钟的那个没等，两秒钟的那个倒是等了

还有两条，得拿回来验验上头那个 `OR` 有没有写反。

### `74301`，A 真没了

给它的租约十分钟。上篇那段 `halt(73)` 再借我用一下。这回用的独立子 JVM。

```text
DISPATCH-IT child case=74301 window=AFTER_HANDLER pid=30540 exit=73
```

Handler 留完回执，回来还没记结果，孩子退了。

这时候 B 还没起来。父进程先把那条 Work 查出来，拿着上头的 `claim_owner` 和 Work ID，分开问了 MySQL 两句。

```sql
SELECT IS_FREE_LOCK(?);

SELECT started_at >= UTC_TIMESTAMP(6) - INTERVAL 10 MINUTE
FROM tb_agent_resume_work WHERE id=?;
```

第一句断言是 1。第二句断言是真的。锁空了，时间还没到。

B 启动，先给改回 `FAILED`，`PROCESS_INTERRUPTED`。再 `poll`，换了名字，第二回领走。

我从两份 Work 上把 `started_at` 拎下来。

```text
第一回    07:11:28.390493
第二回    07:11:29.222391
```

俩领取时间差了 831.898 毫秒。里头还夹着 A 在干活儿的那一段，别拿它当宕机恢复耗时。

倒是够我回答刚才那个问题了。

这回没让它等十分钟。

### `74302`，A 还在

回到两个 Spring 上下文，A 和 B 都给两秒租约。

这笔没调 `expire(id)`。那个 `started_at`，随它自己去。

A 还是等在 Handler 已经返回、还没进 `confirmed` 的地方。查着一张回执，Work 还在 `PROCESSING`。

这回外头等的是这个。

```sql
SELECT started_at < UTC_TIMESTAMP(6) - INTERVAL 2 SECOND
FROM tb_agent_resume_work WHERE case_id=?
```

Awaitility 最多等十秒。等 MySQL 自己说过了，再让 B 去 `poll`。B 在应用里还得照着自己的钟判一遍。

这回我换了个顺序。前面我把 B 拦到 A 回来以后。这回我让 B **整个跑完**，自己先去查一遍，再喊 A。

| 连接号 | 什么时候查的 | Case | Action | Work | 回执 |
|---|---|---|---|---|---:|
| 472 | A 等着 | `EXECUTING` | `DISPATCHING` | `PROCESSING` | 1 |
| 496 | B 跑完了，A 还等着 | `MANUAL` | `RESULT_UNKNOWN` | `TERMINAL_FAILED` | 1 |
| 497 | A 也回来了 | `MANUAL` | `RESULT_UNKNOWN` | `TERMINAL_FAILED` | 1 |

中间放 A 回来那会儿，`07:11:37.428`，日志里还有它的动静。

```text
Discarded superseded Agent workId=13 generation=1
```

我在 497 号连接那行后头，还看着个老熟人。

```text
workError=ResolutionResultUnknownException: PROCESS_RESTARTED_AFTER_DISPATCH_BOUNDARY
```

……谁 `RESTARTED` 了？

没谁。

回去看上篇那句 `return resultUnknown(...)`。查着已有的 Action，派发时间也在，传进去的原因就叫这个名字。

我都已经把 A 和 B 安排在同一个 Java 进程里了。A 还等着我去给它开门呢。

以后要是有人指着这么一行日志问我，你这应用是不是重启过？

我大概得先去找一下进程号了。

## 开头那个 A 呢？

还没过期，又没死的那个。

`74002`。改完我在老地方打了同一行日志。仍然摘这几项。

```text
R04 after B startup case=74002 claimCount=1
work=PROCESSING    workError=null    calls=0
```

437 号连接，B 刚起来。

这次可以往下走一行了。

```java
b.getBean(AgentWorkerScheduler.class).poll();
```

439 号连接，又查一遍。还是 `PROCESSING`，回执 0 张。

我这才把 A 放了。

443 号连接，`RESOLVED`，`COMPLETED`，`DONE`。回执 1 张。`attempt_count` 还是 1。

原来有一回我费了半天劲儿，特意起个 B，写了一大堆断言，最后就盼着它来了以后，什么也别干。

那可别是 B 干脆就干不了活儿吧。

换个 Case。`74201` 让 A 领着先不动。再给 `74201` 塞一份排在后面的活儿。然后来个 `74202`。

我还给 B 的 `batchSize` 设了个 1。

这个 1 我是故意给的。{% post_link BugFix｜我的对账任务查了-1000-条，怎么还没轮到第-201-条？ 前面那回对账 %}，前头占满 200 条，后面那笔说什么都轮不着。

这次挑活儿的 `listDue` 里，`LIMIT` 前面就有这个。

```sql
AND NOT EXISTS (SELECT 1 FROM tb_agent_resume_work busy
                WHERE busy.case_id = due.case_id AND busy.status = 'PROCESSING')
```

`74201` 有人在忙，先不拿它那份后续任务占这一个位置。

B 把 `74202` 办完了。回去查，`74201` 原来那份还在 `PROCESSING`。放了 A，两笔各留一张回执。

哎，等一下。

我明明放进去三份活儿，怎么查了两份就收工了？

翻回去看，刚才查 `74201` 的时候，SQL 里我自己写了个 `work_type='EXECUTE_RESOLUTION'`。后来塞进去那份叫 `ADVANCE_CASE`。

幸好我在 `@AfterEach` 里，清测试数据之前，把 Work 全打了一遍。摘几列，`available_at` 只留时分秒和后头六位。

| Work ID | Case | 干什么 | `available_at` | 状态 | 领了几回 |
|---|---|---|---|---|---:|
| 9 | `74201` | `EXECUTE_RESOLUTION` | `07:11:34.297583` | `DONE` | 1 |
| 10 | `74201` | `ADVANCE_CASE` | `07:11:34.306922` | `PENDING` | 0 |
| 11 | `74202` | `EXECUTE_RESOLUTION` | `07:11:34.334728` | `DONE` | 1 |

10 号还在那儿。一次都没领过。

我又拿 11 号的时间减了一下 10 号的。

`27.806` 毫秒。

10 号比人家早到点。给你一个名额，你放着 10 号不拿，跑去把 11 号给办了。

前面那篇我急得啊，怎么还没轮到后头那一条。

**这回我就盼着 11 号插队。**

至于 A 办完以后，下一轮能不能轮到 10 号？我翻了下测试。

……没下一轮了。上面那张表打完，下一句我就去清测试数据了。

## A 回来晚了，刚才那一次退给我吗？

上面那张表，最后一列我写了个「领了几回」。Work 上的 `attempt_count`。

拿 `74104` 来说，领过两回。Agent 做了几回决策？

这组我上来就把批好的建议给它了。连模型都没请。

我还真另外测了一组，`WorkerDecisionOwnershipIT`。这回让 Agent 自己选下一步干什么。模型还是我在本地给它配的替身。

头一回，A 选了查本地核销记录。第二回，等 A 调进替身里了，先别回来。老办法，拨 `started_at`，让 B 来接。

等我放 A 回来，刚才它琢磨出来的那个主意，已经不要了。

那它刚才花掉的那一次决策预算……

**退给我吗？**

我给一笔留了 2 次，给另一笔留了 6 次。等两边都跑完，去翻决策记录，按 `attempt_no` 摆开。

| 第几回 | 一共准你用 2 次 | 一共准你用 6 次 |
|---|---|---|
| 1 | `VALID_PROGRESS` | `VALID_PROGRESS` |
| 2 | `INTERRUPTED_UNKNOWN` | `INTERRUPTED_UNKNOWN` |
| 3 | 没这行 | `VALID_PROGRESS` |

给 2 次的，A 调了两回，B 一回都没调着。Case 转人工，`DECISION_BUDGET_EXHAUSTED`。

给 6 次的，A 调了两回，B 还能接着调。B 这一回选了联系商家。选是选了，我还特意数了数商家那头的测试替身收着几个请求。0 个。

我想看的倒是最左边那个数。

轮到 B，给它编了个几？

**3。**

没把 A 那个 2 退给我（笑）。

## 这次实际测到了哪儿

前头的坏例子，取的是 R04 修之前那轮 `baseline-interleavings` 里 `WorkerLeaseOwnershipIT` 的记录。这个类当时跑了 9 项，过了 2 项，6 个 Failure，1 个 Error。开头一口气收着俩错的 `74002`，算一个失败用例。

`74100` 那个负数，还有 9 号回执，都在这一轮。改完的进程号、连接号、Work ID 和读数，取的都是 `final-repeat` 这一轮。同一个测试类，`74100` 都从 Work 1 变成 Work 2 了。所以我拿 Case 编号对，没拿两轮自增的主键硬凑。

最早搭测试的时候还有一回，连跑迁移的顺序都让我弄错了。改到一半也有回想给测试客户端套个 Spring 代理，人家是个 `final` 类。这两回没拿来证明 A 抢了谁的活儿。

| 当时跑的 | Surefire | Failsafe | 一共 |
|---|---:|---:|---:|
| 最后那组大一点的专项 | 16 | 67 | 83/83 |
| 本文改完后的读数用的那轮 | 12 | 21 | 33/33 |
| 第一次完整 `clean verify` | 456 | 119 | 575/575 |
| 换独立克隆跑专项 | 4 | 15 | 19/19 |

上篇那会儿的 560 条，全留着。R04 新加 3 个测试类，9 个方法，参数化展开是 15 项。光 `74100` 到 `74105`，就是一个方法换了六个停法。

写这篇我重新核了当时的源码、测试 XML 和数据库读回，拿原来的时间做了减法。没再起一套 MySQL 重跑，也没拿真实模型、商家和退款渠道做实验。

还有几件事儿我不能跟你打包票。

- 这回 A 在那儿干等着，还有个 B 能来跑 `poll`。真就一个 Worker，卡在外头永远回不来，前面那个 `running` 还拦着呢。租约到了也不会给我变出个人来。外部调用得有超时，进程卡死得有人管。
- 这版没有自动续租。租期得留够，实例的时钟和租期配置得对上，专用连接得真能保住会话。两边看的也是同一个 MySQL 主库。断网了多久能被发现、主库换了怎么办，这几条没验。
- 后来正式冻下来的 Baseline V2，还是全新隔离初始化、单应用、单活跃 Worker。这里拉来个 B，是为了看看 A 手里的活儿还能不能乱写。没凭这张成绩单就去开两台跑真业务。

## 面试的时候要是问到这个

> 我在两个 Spring 上下文共用的 MySQL 上，让旧 Worker 停在写完成状态之前。租约过期，新 Worker 领走同一条任务，状态又变成了 PROCESSING。旧更新只查 ID 和状态，居然还能成功。我让每次领取带走递增的代次，用单独的 MySQL 连接持有命名锁，回收时检查这把锁是否已经释放。业务写入在同一事务里锁行，复核代次、持有者和租约，外部调用前也再检查。检查完到发请求之间仍可能换人，已经发出的请求也撤不回来。接手的人看见派发标记却查不到结果，就转人工，不再补发。验证时我特意把新 Worker 按住，只放旧的回来，查它有没有改动新领取和业务记录。

## 收束

我把 `74100` 最后那两次完工的记录挪到一块儿。

```text
改之前    DONE    attempt_count=2    calls=1
改之后    DONE    attempt_count=2    calls=1
```

我要是当时规规矩矩把两边的 `Future` 都等完了，才去查这三项呢？

挺好。光看这三项，两回都过了。

我还得回头夸一句，哎，这俩线程我都等了啊。

后来我才发现，我这条测试里最值钱的地方，是中间有一会儿，我**只等了一个**。

```java
old.proceed.countDown();
oldPoll.get(20, TimeUnit.SECONDS);
```

A 回来了。

B 呢？

先别回来。

**我看看是谁替你交的差。**

---

这回那负的 16.618 毫秒，两个时间我都找着了，连是哪句 Java 取的都能翻出来。

四天以后，轮到 R06 做独立克隆复验。下面这三回，同一个提交 `7cff30d`，同一组 59 条测试。

```text
38/59
58/59
59/59
```

中间还单拎了一组出来看，没往这三行里算。

最后那回全绿了。我回头去找头一回出事儿那一瞬间，Java 那边几点，MySQL 那边又几点。

……

刚才那个 `now`，我还嫌它取得太早了。

**这回，等我想起来取，已经晚了。**
