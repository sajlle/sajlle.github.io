---
title: BugFix｜同一个提交，同一组 59 条测试，怎么跑着跑着就全绿了？
date: 2026-12-31 11:48:06
categories:
  - [BugFix]
  - [技术手记]
tags:
  - Agent Runtime
  - MySQL
  - Redis
  - 集成测试
  - 异步测试
  - 时钟偏差
---

## TL;DR

- 同一个提交，独立克隆下来，挑了 59 条测试跑。头一回挂了 21 条。再跑，剩 1 条。等我把那 1 条的日志找着，去最后那份全绿的报告里一搜，哎，这句话怎么还在？
- 后来我让测试里那只钟快了四分之一秒，照着原来的写法，连着叫了两回 Worker。两回都叫早了。第二回都回来了，离第一份活儿能领，还有 214.419 毫秒。
- 后来有一回，5 条测试，5 条都过了。我改了一下，4 条过了，1 条报错，Maven 退出码 1。嗯。这回对了。

## 这两行，哪行是挂了的？

{% post_link BugFix｜租约都过期了，老-Worker-怎么还能回来替新-Worker-交差？ 上一篇 %}末尾，欠了这么三行。

```text
38/59
58/59
59/59
```

写到这儿我想，先挑个好写的。

第一份二十来条报错，第二份就剩一条了。我把 58/59 和 59/59 那两份测试报告打开，找到同一个方法，看它怎么好的。

方法名有点长。

```java
restartRecoveryShouldContinueTheCaseOnASingleAdvanceChain()
```

两份 XML 里，找到它底下的 `<system-out>`，把打日志的类名这些去掉，留个时间。底下翻日志，时间都按 UTC 来。

```text
04:08:54.704  Agent V1 advance work yielded to a newer one for the same case workId=67 caseId=17
04:11:14.903  Agent V1 advance work yielded to a newer one for the same case workId=67 caseId=17
```

……

我本来还指望拿 `workId` 把这两份分出来。

怎么着，你俩连号都商量好了？

先说好，这是各跑各的测试，另起的进程。两份报告里恰好都叫 67，没让同一份活儿在数据库里坐着等我重跑（笑）。

大意是，我那个处理退款异常的 Agent，手头有个 17 号案子。轮到 67 号 Work 推着这个案子往下走，发现同一个案子已经有份更新的活儿了。

67 说，那让它来吧。

**上面那行挂了。**

底下那行，往下翻，还有一句。中间允许选哪些动作我先省了。

```text
04:11:14.927  Agent V1 decision caseId=17 attemptId=47 ... selectedAction=QUERY_LOCAL_REDEMPTION_RECORD
```

去查本地核销记录了。

上面那份，这个方法底下就那一句让路。再往上翻翻，断言在这儿。

```text
expected: 2
 but was: 1
    at com.coupon.agent.v1.RefundOpsAgentV1IT.restartRecoveryShouldContinueTheCaseOnASingleAdvanceChain(RefundOpsAgentV1IT.java:1002)
```

让了。

**让给谁了？**

## 我这回改的什么来着？

把 `7cff30d` 这次提交翻出来。

```text
fix(agent): classify missing merchant signatures as authentication failures
```

……商家没带签名。

我又把刚才那条测试的文件名复制了一下，在这次提交里搜。

没它。

12 月 10 号，我那个练手的券系统 CouponFlow 做到冻结前的 R06，验的是 Agent 这套 HTTP 接口，谁能进来，进来了能干什么，同一份审批请求再来一次怎么办。

改完换了个目录，拿交上去的那个版本独立还原，挑了一组跟这事儿有关的测试。刚才说「同一组」，我这回还把这三轮报告里的类名、方法名，连带参数化测试后面那个 `[1]`、`[2]`，都拿出来对了一遍。

| 12 月 10 号，都是 `7cff30d` | Surefire 那 25 条 | 新写的 `AgentHttpSecurityIT` | 原来的 `RefundOpsAgentV1IT` | 合计通过 | 退出码 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 头一回 | 25/25 | 5/6 | 8/28 | 38/59 | 1 |
| 第二回 | 25/25 | 6/6 | 27/28 | 58/59 | 1 |
| 最后一回 | 25/25 | 6/6 | 28/28 | 59/59 | 0 |

我加了 6 条测试。

原来那 28 条，给我挂了 20 条。

哈哈哈哈哈。

赶紧先去看我自己新加的那一条。名字起得挺大。

```java
decisionsAndClosureUseAuthenticatedIdentityAndPreserveReplay()
```

我正准备去看它给我回了个 401 还是 403。

```java
Target a = prepared(81301), b = prepared(81302), c = prepared(81303);
```

停这儿了。

往 `prepared` 里跟。

```java
long id = fixture.waitingCase(app,subject);
```

`MerchantFixture.java:197`，我要一个等着商家给证据的案子。

还在调查。

……我准备拿来验权限的东西，都没准备好。后头那些谁能批、谁不能批的断言还没轮上呢。

把另一个类里那 20 条也拿过来，按挂在哪儿分一下。

| 头一回，两个类合起来 | 几条 |
| --- | ---: |
| 要 `WAITING_EVIDENCE`，拿到 `INVESTIGATING` | 16 |
| 要看查本地核销记录这个动作，动作列表是空的 | 2 |
| 没查着要的那条 Review | 1 |
| 决策次数要 2 次，只有 1 次 | 1 |
| 找执行动作，`orElseThrow()` 给了个 `NoSuchElementException` | 1 |

最后那个，Maven 给我算在 Error 里。前面 20 个是 Failures。

第一行 16 条，刚才那条占 1，剩下 15 条在同一个地方摔的。

```java
private Long reachWaitingEvidence(String requestKey) {
    RefundCasePacket packet = usedConflictPacket();
    doReturn(packet).when(diagnosisService).diagnose(anyString());
    Long caseId = creationService.create(packet.refundNo(), requestKey).agentCase().getId();
    worker.poll();
    worker.poll();
    assertThat(caseMapper.getById(caseId).getStatus()).isEqualTo(AgentCaseStatus.WAITING_EVIDENCE);
    return caseId;
}
```

哎，我都叫了你两回了。

新写的 HTTP 测试呢？翻回去看 `waitingCase`。

也叫了两回。

## 这两句我当时是怎么算的

我给它备了个退款跟核销撞一块儿的案子。这个测试里，下一步选哪个动作，我都给它安排好了。

| 我打算干的事儿 | 办完了去查案子 |
| --- | --- |
| 建案 | `INVESTIGATING` |
| 第一回，选 `QUERY_LOCAL_REDEMPTION_RECORD`，查本地核销记录 | `INVESTIGATING` |
| 第二回，选 `CONTACT_MERCHANT`，要找商家问问 | `WAITING_EVIDENCE` |

到这儿我就能把案子拿去给后面的测试用了。真让发请求的那份 Work 去找测试里的商家，还得往下跑。

我现在把右边那一列遮住两行，就留个 `INVESTIGATING`。

你说我跑到哪儿了？

……

刚建完是它，老老实实办完第一步也是它。

合着我这条断言，管我要的东西到了没有，倒是管对了。没到，差几步，光凭它我数不出来。

得，还是去找开头那个能数的吧。

## 这个 1，我自己给它加的

`RefundOpsAgentV1IT.java:1002`。

```java
assertThat(recovered.getDecisionAttempts()).isEqualTo(2);
```

它上面几句。

```java
jdbcTemplate.update("""
        UPDATE tb_agent_resume_work SET status = 'PROCESSING', attempt_count = 1, started_at = ?
        WHERE case_id = ?
        """, LocalDateTime.now(Clock.systemUTC()), caseId);
attemptService.reserve(caseId);

startupRecovery.recoverInterruptedAttempts();
worker.poll();

AgentCaseRecord recovered = caseMapper.getById(caseId);
```

刚说完叫了两回。

这条，**就叫了一回**。

前两篇我连着折腾了好几个 Java 进程。这条老测试倒省事儿，没杀进程。建好案子，我自己把 Work 改成领走了的样子，决策机会先占掉一次，结果没给它写。接着直接叫启动恢复来收拾。

先别把两个 1 算到一块儿啊。

一个明晃晃地写在 SQL 里，`attempt_count = 1`，这份活儿领过一回。

另一个是底下那句 `reserve`，这个案子用掉一次决策预算。上篇专门算过这笔账，中间断了，那次也不退。

1002 行数的是后一个。

我想的是，已经花出去 1 次，恢复回来，往下走一步，再花 1 次。

刚好 2 次。

开头那句 `attemptId=47` 呢？

……那是那条决策记录的 ID。先别给我加 47 啊。

现在有个问题。我既然怕它只花 1 次，这条测试为什么还特意起了个名字，叫就沿着**一条**链往下走？

我回头看了看那句断言底下。

除了看它查没查本地核销记录，我还数了数库里 `ADVANCE_CASE` 这种往下推案子的活儿，`PENDING`、`FAILED`、`PROCESSING` 三种加起来，还剩几份。

我要 1 份。

当时我还怕它花 3 次呢。

## 给你两份，去吧

我那句手写的 `UPDATE`，少写了一样东西。

上一篇 A 报到的时候，领走了 Work，数据库里还留了个 `claim_owner`。这份我没给它填，还是 `NULL`。

启动恢复有这么个条件。

```sql
OR (#{startup} AND claim_owner IS NULL)
```

原来领走的那份，能捡回来，记成 `FAILED` 等着再领。

另外，刚才我还占着一次没出结果的决策。恢复那边一看，案子还在调查，还有预算，得让它接着办吧？又给它排了一份往下推的活儿。连去重键都另起了个名字。

```java
"case:" + agentCase.getId() + ":after-interrupt:" + attempt.getId()
```

我挺想在这儿贴一张表，左边写 67，右边把那份新活儿的 ID、几点能领，挨个儿填上。

12 月 10 号跑出 58/59 那回，挂掉的那条测试，XML 里只给我留了个 67。

能不能顺手给它填个 68？

我去翻了头一回 38/59 的报告，同一条测试也挂了，同一个 17 号案子。那句让路的日志里写的是……

```text
04:06:42.944  ... workId=40 caseId=17
```

算了，别顺手了。

到 12 月 15 号，做稳定性专项，给这事儿编了个号，叫 F01。我拿当时做到 R12 的版本 `0ef3800`，在测试里给 `poll` 前后各加了一次查询，另外接根线去 MySQL 看。

先借这回的表用一下。还是开头那个测试方法。**这回它过了。**

隔了五天，中间交了好几回代码，这表能借吗？

我把加观察之前的测试类、`AgentWorkerScheduler` 和 `AgentResumeWorkMapper.xml` 跟 `7cff30d` 对了一遍。还顺着 `AgentStartupRecovery` 往下翻，谁去捡那份没填 `claim_owner` 的，谁又排了份带 `after-interrupt` 的。这一路也对过了，没变。

下面的时间都用 UTC，我把日期和相同的时分省了。

12 月 15 号，12 点 48 分。进 `poll` 之前，MySQL 说现在是 `08.724039`。案子换成 18 号了。

| Work | 状态 | 领过几次 | `available_at` | 到点了没 |
| --- | --- | ---: | --- | --- |
| 68 | FAILED | 1 | 08.704328 | 到了 |
| 69 | PENDING | 0 | 08.716500 | 到了 |

```text
08.733  ... yielded to a newer one for the same case workId=68 caseId=18
08.750  ... decision caseId=18 attemptId=47 ... selectedAction=QUERY_LOCAL_REDEMPTION_RECORD
```

出来以后，`08.769389`，再查。

| Work | 状态 | 领过几次 | `available_at` | 到点了没 |
| --- | --- | ---: | --- | --- |
| 68 | DONE | 2 | 08.704328 | 到了 |
| 69 | DONE | 1 | 08.716500 | 到了 |
| 70 | PENDING | 0 | 08.761292 | 到了 |

我先看见俩 `DONE`。

好家伙，叫了一回，给我办完了两份。加上我自己先占的那一次……

哎，我刚才怕它花到 3 次，这不就 3 次了吗？

再往下一看，**第三份都到点了**，你怎么不给我一块儿办了？

## 你俩看的不是同一张名单啊

我回去看 `poll`。

```java
for (AgentResumeWorkRecord work : workMapper.listDue(properties.getWorkerBatchSize())) {
    if (!acceptingWork) {
        break;
    }
    process(work);
}
```

这个 `for`，我以前看它，经常从 `process` 点进去。

这回先看右括号。

`listDue` 什么时候查？

进这个循环的时候查一回。回来个 List，挨个儿办。办到一半又往数据库里添了一行，手里这张单子可不会跟着多印一行。

所以 70 号先等等。

那前面俩呢？

去 `AgentResumeWorkMapper.xml` 里翻，先摘 `listDue` 选人的这几句，把 XML 转义还原一下。

```sql
WHERE status IN ('PENDING', 'FAILED')
  AND available_at <= CURRENT_TIMESTAMP(6)
  AND NOT EXISTS (SELECT 1 FROM tb_agent_resume_work busy
                  WHERE busy.case_id = due.case_id AND busy.status = 'PROCESSING')
ORDER BY available_at ASC, id ASC
LIMIT #{limit}
```

68 跟 69 都到了点，同一个案子这会儿也没人在办，68 排前头。

这回点进 `process`。先 `claims.claim(...)`，没领着，直接 `return`。领着了，接着往下走，才有这么一句。

```java
claim.run(() -> processClaim(work));
```

哎，开头那句「让它来吧」，我在 `processClaim` 里找着了。

```java
if (isSupersededAdvance(work)) {
    workMapper.markDone(work.getId(), work.getAttemptCount() + 1, LocalDateTime.now(clock));
    log.info("Agent V1 advance work yielded to a newer one for the same case workId={} caseId={}",
            work.getId(), work.getCaseId());
    return;
}
```

所以 68 号还真得先把这份活儿领到手，才轮得到它说「我不干了」。

它到这儿看一眼，哦，有 69。给自己记个 `DONE`，回去了。底下那句 `agentService.advance`，它没走到。

69 接着走，查本地核销记录。要再往下走，排个 70。

所以俩 `DONE`，只多花了一次决策预算。

我又点了一下 `isSupersededAdvance`。它还会查后面有没有已经办完的推进任务。先看这回 68 能碰上的这个，`countNewerLiveWork`。

```sql
SELECT COUNT(*) FROM tb_agent_resume_work
WHERE case_id = #{caseId}
  AND work_type = #{workType}
  AND id > #{id}
  AND status IN ('PENDING', 'FAILED', 'PROCESSING')
```

我把上头那句 `available_at` 复制了一下，过来搜。

没有。

……

假如我给 68 一张纸。

上头就写 68 一个号。

68 能不能给 69 让路？

## 我从 69 那儿借一微秒

先说好，这段是我写博客的时候拿上面那张表推的。刚才实测进 `poll` 之前都 `08.724039` 了，下面这个数是我编的。

假设两份都提交了，库里就摆着那两行。这回把 `listDue` 查名单的时刻挪到 69 能领的前一微秒。

```text
68 能领    08.704328
现在       08.716499
69 能领    08.716500
```

别的条件都满足，68 自己也顺利领到了。

`listDue` 给我几个号？

一个。68。

轮到 68 去问，比我新的、还没办完的，有几个？

也一个。69。

哎，那你来吧。

68 打了句日志，回到刚才那个 `for`。

下一个。

**没有下一个了。**

哪怕打日志的时候 69 早到点了，这一趟也走完了。

我外头那句 `worker.poll()` 回来了。赶紧去看案子，这会儿决策预算花了几次？

```text
expected: 2
 but was: 1
```

能对上。

那能不能到这儿就结案，说 12 月 10 号这条测试挂掉，是因为 MySQL 慢了一微秒？

差点儿。咱们倒回 `process` 门口，看看刚才领活儿那两行。

```java
WorkerClaim claim = claims.claim(work, instance.owner(), LocalDateTime.now(clock));
if (claim == null) return;
```

上一篇拿它来查代次和命名锁，这回看看领活儿那句 `UPDATE` 里，紧挨着它俩的是什么。

```sql
WHERE id = #{id} AND status IN ('PENDING', 'FAILED') AND available_at <= #{now}
  AND attempt_count = #{previous} AND IS_USED_LOCK(#{owner}) IS NOT NULL
```

刚才选进名单用的 `CURRENT_TIMESTAMP(6)`。到这儿换成了 `#{now}`，Java 递进来的。

哪怕我知道 69 上了名单，还得知道轮到它，领着了没有。

我现在连 12 月 10 号那份名单都没有。

能从那句日志里抠出来的是，**那一趟还真有活儿领着了。** 67 得先领着，才能走到给人让路的地方。至于它给谁让了路，那一位在没在名单里，后头发生了什么，人家没给我打。

我差点儿给这 21 条写了个统一的原因，叫「Worker 轮询的时候没查到任务」。

还好先看了一眼剩下的那一条。

## 我还量过一次，怎么就晚了呢

翻到当时留的一个文件，`clock-restore.json`。

先看最短的那趟，来回 0.48 毫秒。照里面的算法，宿主机减虚拟机，估出来在 `-0.293427` 到 `+0.186573` 毫秒之间。

正负都有。谁快还说不准。

我又看了一眼它是怎么取的。

起来个临时的 MySQL 容器，进去跑了个 `date`。

……连个 `SELECT` 都没跑啊。

再看看几点取的。把同一个测试头两回让路的时间放旁边。

```text
04:06:42.944    workId=40  这回挂了
04:07:57        量了一下
04:08:54.704    workId=67  这回也挂了
```

上一篇结尾我说等我想起来取，已经晚了。

对头一回，晚了。

**对第二回，还早了。**

第二回以后我倒是往 MyBatis 那边加了点儿东西。`listDue` 查了个空，或者 `claim` 没改着，赶紧再往库里看看。

把那轮也补回来。

| 12 月 10 号 | 跑的什么 | 通过 |
| --- | --- | ---: |
| 头一回 | 原专项 | 38/59 |
| 第二回 | 原专项 | 58/59 |
| 单拎出来，带观察 | `SpringSecurityConfigTest` 1 条，加上刚才那个老类 28 条 | 29/29 |
| 撤了观察，再跑原专项 | 原专项 | 59/59 |

加完人家好了，撤了人家也好了。

更有意思的是，照我刚才拿 68、69 编的那个例子，`listDue` 空不空？

不空。

`claim` 改着了没？

改着了。68 嘛。

我守着的两个地方，它连一个都不用踩。

## 给我挂一个看看

12 月 15 号，我把原来的 59 条拿出来，又带上 9 条 Redis 的，为什么带它们一会儿说。

这时候已经隔了好几轮整改了。开头那个测试方法、刚才翻的 Worker 和 Mapper 我都回去对过。先用当时没加观察的 R12 版本，跑两回。

```text
68/68
68/68
```

行。那我问个小一点儿的问题。

就 `reachWaitingEvidence` 里那两句挨一块儿的 `worker.poll()`，我这样写，有没有可能连第一步都走不出去？

我往测试里加了这么几句。

```java
var lead = properties.getWorkerPollDelay().dividedBy(4);
org.mockito.Mockito.doAnswer(call -> java.time.Instant.now().plus(lead))
        .when(approvalClock).instant();
Long caseId = reachWaitingEvidence("ahead-of-database");
assertThat(caseMapper.getById(caseId).getDecisionAttempts()).isEqualTo(2);
assertThat(fakeMerchantClient.requestCount()).isZero();
```

名字叫 `approvalClock`，在这套测试里，排活儿取时间也用着它。建案那儿取个 `LocalDateTime.now(clock)`，一路跟着那份 `ADVANCE_CASE` 写进 `available_at`。

默认轮询间隔 1 秒，我除以 4。每回来问测试里的这只钟，我都照着 JVM 现在的时间，往前多给 250 毫秒。

它还接着走。

我没去动电脑的时间，也没给 MySQL 拨表。这个 250 是我自己加的。12 月 10 号差了多少，还是不知道。

前面那张 68、69 的表，取自这轮报告。往同一个文件的头上翻，第一份活儿就挺给面子的。

```text
case_id=1    id=1    available_at=12:48:02.836828
```

四回去查这条记录。日期还是 12 月 15 号。

| 什么时候去看的 | MySQL 连接号 | MySQL 说现在几点 | 状态 | 领过几回 |
| --- | ---: | --- | --- | ---: |
| 头一次 `poll` 进去前 | 19 | 12:48:02.603858 | PENDING | 0 |
| 出来 | 20 | 12:48:02.611371 | PENDING | 0 |
| 第二回进去前 | 21 | 12:48:02.616277 | PENDING | 0 |
| 又出来了 | 22 | 12:48:02.622409 | PENDING | 0 |

我最喜欢最后一行。

```text
12:48:02.836828
12:48:02.622409
---------------
       214.419 ms
```

我连着催了它两回。每回还特意多连两趟数据库，耽误点儿工夫。

两回都催完，离它能上班还早着呢。

```text
expected: WAITING_EVIDENCE
 but was: INVESTIGATING
```

哎，这个我认识。头一回那 16 条。

这次我能多说一句了，走到哪儿了？

第一份活儿都没领过。

刚才那两回 68/68 跑完，这回为了看读数，我单拎了三个类出来。`ApprovalRaceAssertionsTest` 那 3 条，Redis 那 9 条，再加上 `RefundOpsAgentV1IT` 原来的 28 条，和刚塞进去这条快了四分之一秒的。

一共 41 条，过了 40 条。挂的就是新塞进去这条。

开头那个重启恢复，刚才还拿人家的表讲了半天，人家过了。

**我能让自己写的那两句 `poll` 都白跑。我还没本事把 12 月 10 号叫回来。**

## 等等，你这回准备叫它几次？

这个问题我想了半天。

我那条 `reachWaitingEvidence`，第一回查本地，第二回要证据。假如我把它改成下面这样呢？随手写的，没往项目里放。

```java
await().atMost(Duration.ofSeconds(2)).until(() -> {
    worker.poll();
    return caseMapper.getById(caseId).getStatus() == AgentCaseStatus.WAITING_EVIDENCE;
});
```

刚才那 214 毫秒，等得起。两秒钟，够它叫好多回了。

有个地方挺不划算的。

我现在拿这个案子去给后面一条测试用，跟人家说，放心，正等着要证据，商家那儿还没收到请求呢。

人家问我，你叫了几次？

我说不知道，我叫到它答应为止。

……

尤其开头那个重启恢复。我想看看这一趟，旧的能不能让，新的能不能接上。我在外头给它补了第二趟，这条测试还替我看得住这事儿吗？

最后改成这样。

```java
private void pollDue(long caseId) {
    WorkReadiness.awaitNext(probe.observer, caseId, approvalClock);
    worker.poll();
}
```

`worker.poll()` 往下挪了一行。

就这一行，我还挺想给它画个圈的。

**等的那段代码里，一句 `poll` 都没有。**

等的时候，另一个连接只读。`WorkReadiness` 里这句 SQL，我想让你猜一下最后一行。

```sql
SELECT id, status, attempt_count, available_at, CURRENT_TIMESTAMP(6) db_now,
       available_at <= CURRENT_TIMESTAMP(6) due
FROM tb_agent_resume_work
WHERE case_id=? AND status IN ('PENDING','FAILED','PROCESSING')
ORDER BY id DESC
```

哎，上面 Worker 拿名单，`available_at ASC, id ASC`。

我给它等活儿，`id DESC`。

谁写反了？

回去看 68 跟 69。我要是挑个最早能领的，问它到了没有，68 老早就到了。要是问「有没有一条到了」，68 还能举手。

刚才差的那一微秒，我还是没等着。

这几条测试里，我知道刚给哪个案子排了什么活儿，得等后面那份。查完库，再看一眼我自己这儿几点。

```java
var app = LocalDateTime.now(clock);
```

……我怎么又给它起了个叫 `app` 的名字。

前面 `fixture.waitingCase(app,subject)` 那个 `app` 是 Spring 上下文。这个 `app` 是个时间。

`pollDue` 传进来的 `approvalClock`，到了 `awaitNext` 里叫 `clock`。跑刚才那条快了四分之一秒的测试，这儿读的也是那只快表。

再摘底下这几句。

```java
var next = rows.getFirst();
return ((Number) next.get("due")).intValue() == 1
        && !app.isBefore((LocalDateTime) next.get("available_at"));
```

数据库说到点了，Java 这边也到了。前面 `listDue`、`claim` 各问一回，我也各问一回。

没行，或者还有人占着 `PROCESSING`，这几处本来就该准备好了，直接报错。有活儿没到点，立刻看第一眼，往后每隔 10 毫秒看，默认最多等两秒。超时把最后那次查到的东西带出来。

这个 `ORDER BY id DESC`，生产里那句没动啊。也没拿测试查出来的 ID 硬塞给 Worker。等到我觉得可以了，撒手，让它自己去查、自己去领。

原来叫两次的 `reachWaitingEvidence`，现在长这样。

```java
pollDue(caseId);
pollDue(caseId);
assertThat(caseMapper.getById(caseId).getStatus()).isEqualTo(AgentCaseStatus.WAITING_EVIDENCE);
```

得分开等。头一回不办，第二份活儿都还没给我排呢。

HTTP 测试里摔过一回的 `waitingCase`，也在两句 `poll` 前面各等一次。开头那条重启恢复，就 `pollDue(caseId)` 一次。

加了四分之一秒的那条过了。原来要的 `WAITING_EVIDENCE`，再看案子正好花了两次决策预算。测试商家那边收到几个请求？

0 个。

## 我把 Worker 关了

新写的测试里有这么一句。

```java
worker.stopAcceptingWork();
```

刚把人家等来上班，你又让人家别干了？

哎。我就怕我这个 `awaitNext` 写得太好了。

```java
worker.stopAcceptingWork();
try {
    assertThatThrownBy(() -> reachWaitingEvidence("no-progress"))
            .isInstanceOf(AssertionError.class)
            .hasMessageContaining("WAITING_EVIDENCE").hasMessageContaining("INVESTIGATING");
    assertThat(queue.listDue(20)).singleElement().satisfies(work ->
            assertThat(work.getAttemptCount()).isZero());
} finally {
    worker.startAcceptingWork();
}
```

我等的那份活儿，库里有，时间也到了。

叫一回，没人干。

再去等，哎，库里还有，时间也到了。

还是刚才那份（笑）。

第二回又没人干。走到老地方，`WAITING_EVIDENCE` 没等着，还是 `INVESTIGATING`。回头看，能领的正好一份，领过 0 回。

外头这一条测试，过了。

我还拿了个压根儿没活儿的案子去问，把取时间的那句故意弄得抛异常，拿一分钟以后才到点的活儿只给 250 毫秒让它等。该直接报错的报错，扔进去的那个异常拿出来还是它自己，该超时的把 `available_at` 和超时的原因给我带回来。

这几条里我最喜欢把 Worker 关了的这条。

光看那句 `awaitNext`，它两回都等成功了。

## 还有一种 0，等到明天也白搭

假如我在创建案子的那个事务里，给它插了一份 Work，没提交，就在这儿等另外一根连接看见它。等到了，再往下走，提交。

……

我俩商量得还挺好。

这回我把写那头单开了个线程。Spring 事务里走建案那条路，先自己查，确定有一份了，把案子号递出来，拿个 `CountDownLatch` 挡在提交前面。

外头拿着这个号，另外查。还专门在放它走之前叫了回 `worker.poll()`。

下面是 12 月 15 号第一次完整回归留下来的读数。又是一套新库。巧了，又叫 18 号，跟上头 68、69 那一组别接着读。

| 我在外头什么时候去看 | 70 号 Work | 领取次数 |
| --- | --- | ---: |
| 里面查到 1 条，还没放它提交 | 外头查到 0 条 | — |
| 放它提交，写那头的 `Future` 也等完了 | PENDING | 0 |
| 再走一趟 `pollDue` | DONE | 1 |

放它提交之前叫的那一趟，没领着。看第二行，写那头都提交完了，70 号还在那儿等着，领过 0 回。

提交完那眼，`available_at` 是 `13:19:51.388800`，MySQL 已经 `13:19:51.402119`。后来领的时候，`started_at` 是 `13:19:51.407527`。

跟刚才那 214 毫秒放一块儿看。

一份，我站在外头，连行都没瞧见。

一份，我连行都瞧见四回了，还不让领。

平常我在 Java 那头打个断点，走到 `creationService.create(...)` 下一句，手里已经有 `caseId` 了。

这两份，**我都有 `caseId`**。

## 那一微秒，有没有真拿去试过？

拿去了。

换一份活儿，75 号。给它定了个到点的时间，微秒这几位我特意挑了个好认的。

```text
13:20:51.123456
```

隔离的 MySQL 8.0.46，拿测试连接做 `SET SESSION timestamp`，同一回里先读 `CURRENT_TIMESTAMP(6)` 核对，再拿 SQL 直接数一遍，跑一遍项目的 `listDue(20)`。做完把会话时间设回 `DEFAULT`，事务回滚。没去拨整台机器的钟。

| MySQL 这会儿几点 | 直接按 ID 和到点条件数 | `listDue` 查出来几份 |
| --- | ---: | ---: |
| 13:20:51.123455 | 0 | 0 |
| 13:20:51.123456 | 1 | 1 |
| 13:20:51.123457 | 1 | 1 |

正好相等那一行，MySQL 这边先停在 `13:20:51.123456`。

换我给 `claim` 递时间。

```java
assertThat(queue.claim(work.getId(), 0, owner, due.minusNanos(1000))).isZero();
assertThat(queue.claim(work.getId(), 0, owner, due)).isOne();
```

第一个减的是 1000 纳秒，正好一微秒。名单里都有了，拿早一微秒的时间去领，改动 0 行。递个相等的，1 行。

前面 68 号给还没到点的 69 号让路，我拿纸算的。这里就一份活儿，挑进名单、拿到手里，两个 `<=` 上的等号我都去试了。

有个事儿差点忘了说。

刚才我说，加了四分之一秒那条改完过了。那回的成绩单呢？

```text
改之前    40 过，1 挂
改之后    40 过，1 挂
```

哈哈哈哈哈。

哎，等一下。

开头那 59 条，我还特意把类名、方法名，连后面那个方括号都拿出来对了一遍。

怎么到了这两个 41，我就对了个加法？

我又去翻了两份报告。两回都来考试的，有几条？

**32 条。**

| 我挑了哪几个类 | 改前那回 | 改完头一回 |
| --- | ---: | ---: |
| `ApprovalRaceAssertionsTest` | 3 | 3 |
| `RefundOpsAgentV1IT` | 29 | 32 |
| `SeckillRedisLuaIT` | 9 | — |
| `AgentHttpSecurityIT` | — | 6 |
| 合计 | 41 | 41 |

……我就知道你要看右边那个 32。

看左边。3 加 29。

这 32 条，第二回一条没少，全过了。快了四分之一秒那条也在里头。

Redis 那 9 条这回没叫来。换了 6 条 HTTP 的，又往 `RefundOpsAgentV1IT` 里添了 3 条。加起来，哎，又是 9 条。

这回挂的，就是刚才拿 75 号试那一微秒的。

上一回呢？

**上一回人家都没参加考试。**

头一版搁在同一个事务里连着查，下面是那回的两行。时间跟刚才那轮不一样。

```text
F01 session deltaUs=-1 id=75 due=2026-12-15T12:51:15.123456 now=2026-12-15T12:51:15.123455 count=0
F01 session deltaUs=0 id=75 due=2026-12-15T12:51:15.123456 now=2026-12-15T12:51:15.123456 count=0
```

读回来的时间已经变了。`listDue(20)` 那边，两回都是 0。

我当时疑心上了 MyBatis 的[本地缓存](https://mybatis.org/mybatis-3/zh_CN/java-api.html)。同一个 `SqlSession` 里，再问一遍同样的问题，有可能把上一回的结果给我。两回递给 Mapper 的都是个 20，我在旁边改的会话时间，哪儿写在这个 20 里了？

后来每个点单开一个事务，旁边加上刚才那句直查，能对上了。头一版第二回那句 SQL 到底发没发到 MySQL，我没抓着，先不给缓存定案。

中间还有一回，连 40 都没有。

我多写了个 `finally`。

……这回原因挺好找的。

## 刚才另外那 9 条，怎么还管起库存来了？

F01 说的是刚才那个 Agent。F02 这事儿，写{% post_link BugFix｜我的对账任务查了-1000-条，怎么还没轮到第-201-条？ 第三篇 %}的时候，我在快到结尾的地方交代过一句。

R11 那次，我新写的 11 条对账测试都过了。第一次跑全量，650 条过了 642 条。挂掉的 8 条，全在原来的 `SeckillRedisLuaIT` 里。

我把这 8 条断言想要的数拿出来，摆到一块儿。

| 想要几 | 几条 | 实际拿到几 |
| ---: | ---: | ---: |
| 1 | 5 | -5 |
| -8 | 1 | -5 |
| -6 | 1 | -5 |
| -4 | 1 | -5 |

好整齐。

我以前看这份报告，一直在看这 8 个 `-5`。

写到这儿我才想起来，这个类有 9 条啊。

还有一条你怎么过去的？

```java
stockExhaustedShouldReturnMinusTwoWithoutBusinessWrites()
```

库存没了，应该给我个 `-2`。

我去预扣那段 Lua 里找 `-2`。

```lua
local stock = tonumber(redis.call('GET', stockKey) or '0')
if stock <= 0 then
    return -2
end
```

再往下翻二十来行。

```lua
local t = redis.call('TIME')
local nowMs = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
if nowMs < beginTimeMs or nowMs > endTimeMs then
    return -5
end
```

……

**那一条绿的，压根儿没问几点。**

## 我九月份明明写过这个啊

还写了个{% post_link BugFix｜AgentV0Bug：Redis集成测试出现1ms-flaky，最后发现是跨域时钟比较 差了 1 毫秒的 Bug %}。

九月份那回，Lua 问 Redis 几点，把时间写进 ZSet 的 score。我在外面掐头掐尾，非要拿 JVM 的时间把它给夹住。后来前后也问 Redis，看看它自己写的数落不落在这两头中间。

这回我又看见 `System.currentTimeMillis()` 了。

```java
long nowMs = System.currentTimeMillis();
long endTimeMs = nowMs + Duration.ofMinutes(5).toMillis();
```

开始时间在底下，`nowMs - Duration.ofMinutes(1).toMillis()`。

Java 给活动定了个时间，往前一分钟开始，往后五分钟结束。到 Redis 这儿，Lua 拿它自己的 `TIME`，看看这张券现在能不能抢。

哎，给测试造活动那几句也换成 Redis 的时间，不就行了吗？

我拿 Redis 的时间给 Redis 出题，问它「现在」在不在「现在往前一分钟到往后五分钟」之间。

那 Java 跟 Redis 这回差了多少？

问都没问。

更何况这个 `-5`，早了跟晚了，它给我的还是同一个数。

12 月 14 号那份日志里，有几行摆在一起，特别像是能给这事儿结案的样子。

| UTC | 我翻到了什么 |
| --- | --- |
| 11:58:49.526 | 一条 Flyway 日志 |
| 12:02:16.429 | 隔了 206.903 秒，日志又接上了 |
| 12:02:18.959 | Hikari 提醒 `Thread starvation or clock leap detected` |
| 12:02:27.154 | 这一组测试的 Redis 容器启动完了 |

再对宿主机那头，附近还有睡眠、唤醒的记录。

我试着把它写成一句话，我电脑睡着了，等醒来的时候，活动已经结束了。

写到「活动」俩字，回头一看。

……我这活动还没往那台 Redis 里放呢。

睡醒以后，虚拟机里的钟跟宿主机有一阵儿没对上？有可能。拿刚才那 206.903 秒当它俩差的时间？那是两行日志隔了多久。

后来原样单跑，9 条全过。那回还专门用了 `caffeinate -i`，别让电脑闲着闲着睡了。再跑全量，650/650。

12 月 10 号，我缺一句 MySQL 那会儿几点。

12 月 14 号，我又缺了一句。

## 那你倒是早点儿问啊

12 月 15 号，给原来这 9 条的预扣前后加了读数。拿 JVM 的时间、活动起止、Redis 的 `TIME`，再去看结果，库存、配额、预约、pending 都查。

数了一下，10 回。

有条专门拿同一个请求来两回的（笑）。

加了观察，跑前跑后都要多花时间。这份我单留着看，后面正式连着跑的那几轮，没把这一圈读数也塞回老测试里。

我另外拿了三张测试券，都是 10 份。还是那段生产 Lua，Redis 7.2.13 真的去问 `TIME`。我动一下 Java 那头拿来出题的那个 `nowMs`，窗口还是六分钟宽。

下面几笔取自改完第一次全量。中间那一列是我在 Lua 前后问的两回，跟 Lua 自己在里面问的那一回，别当成一回事儿。

| 出题时拿的时间 | Redis 前后两眼，毫秒 | 返回 | 剩几份 | 用户配额计数 |
| --- | --- | ---: | ---: | --- |
| 往后加 2 分钟 | 1797340830373 ～ 1797340830374 | -5 | 10 | 没有 |
| 照常 | 1797340830381 ～ 1797340830382 | 1 | 9 | 1 |
| 往前减 6 分钟 | 1797340830388 ～ 1797340830389 | -5 | 10 | 没有 |

头一张券，开始时间 `1797340890370`。我去的时候还得等将近一分钟。

最后一张，结束时间 `1797340770385`。去晚了，也差不多一分钟。

两头给我一样的 `-5`。拒掉的两笔，没多出请求记录、预约 Hash、pending 成员和回补标记。中间那笔，Hash 有了，pending 里也有它。

至于刚好踩在开始那一毫秒、结束那一毫秒，算不算来得及？

我没站在这儿掐秒表。

单开一组，在测试脚本前头把取 `TIME` 这一下换成我给的数，其余 Redis 操作照跑。每个点我还给它多塞了 999 微秒，看那句 `math.floor` 怎么算。

```text
开始 1800000000000    结束 1800000000002

早 1 毫秒      -5
刚开始          1
中间            1
正好到结束      1
晚 1 毫秒      -5
```

两头都算。

到这儿，给我个时间，我能告诉你该不该扣了。

12 月 14 号那 8 回呢？

……你先给我个时间。

## 查两边几点，我怎么记了三个数

还是 12 月 15 号第一次全量，单独验运行环境那一组，`RuntimeClockIT`。我从 `CLOCK` 那两行里抄几个数。它自己起的测试容器，别拿去替前面那几笔对表。

同一分钟，13 点 23 分，UTC。

| 我去问谁 | 我开口的时候 | 人家告诉我 | 我听完的时候 |
| --- | --- | --- | --- |
| MySQL | 33.419218 | 33.419489 | 33.421264 |
| Redis | 33.421430 | 33.421684 | 33.421774 |

我拿 MySQL 告诉我的那个数，减一下左边。

```text
33.419489 - 33.419218 =  0.000271
```

MySQL 快了 271 微秒。

等一下，减一下右边。

```text
33.419489 - 33.421264 = -0.001775
```

MySQL 慢了 1775 微秒。

……我统共就问了它一回。

我知道它回的数，知道我什么时候去的、什么时候回来的。它在那头看表那一瞬间，我这儿正好几点？

不知道。

假定中间钟没跳，远端减 JVM，拿刚才这两头圈一下，再各让一微秒给记录精度。耗时我旁边还拿 `System.nanoTime()` 另算了一份。

| 这一趟 | 估出来的范围，微秒 | 单调计时的往返，纳秒 |
| --- | --- | ---: |
| MySQL | -1776 ～ +272 | 2043458 |
| Redis | -91 ～ +255 | 344166 |

上头 75 号 Work，早一微秒我都不让它领。到这儿，连 MySQL 比我快还是慢都不敢说。

所以我给这套隔离环境定了个开跑之前的规矩。默认轮询间隔一秒，每一头给它不到半轮。各自整个区间都得落在正负 500 毫秒里面，来回花的时间，两种算法都得小于 500 毫秒。两头往相反方向跑，合起来也得差不到一轮。

这儿可千万别顺手给上面那句 `available_at` 加个 500 毫秒啊。

尤其是我自己刚给测试加了 250 毫秒，俩 `poll` 都能白跑。过了这道检查就能放心照原来那样写？

那头两回都叫完了，还欠人家 214.419 毫秒呢。

比方说，我这儿看着离活动结束还有一毫秒，Redis 给我回了个 `-5`。我能拿开跑之前那张表去跟它理论吗？

「你明明只比我快了不到 500 毫秒啊！」

……快两毫秒就够我抢不着的了。

真卡在边上，得看 Lua 做判断那会儿，Redis 自己说几点。那一笔凑不齐证据，分不清先后，就单拎出来。

中间电脑睡过了，或者跑着跑着卡住了，先停下来，重新对表。

换到前面那个案子也一样。别回头 Agent 连一次决策的机会都没拿着，我给模型记个错。

## 这回我就盼着它给我报个错

我把 JVM 的默认时区换成 `Asia/Shanghai`，MySQL 会话照旧用 UTC。就给这次测试进程换。

跑一下预检那组。

```text
5/5    Exit 0
```

……

你倒是拦我一下啊。

我抱着刚才那三个数折腾半天，前后比的是时间线上那一个点。上海这会儿晚上九点，UTC 下午一点，拿 `Instant` 去对，当然能对上。

回头看业务里那句。

```java
LocalDateTime now = LocalDateTime.now(clock);
```

再去看项目里给的 `Clock`。`Clock.systemDefaultZone()`。

我给它个下午一点，它写了个晚上九点进 `DATETIME(6)`，另一头拿着下午一点来比。光盯着两个 `Instant` 看，能看见这八小时吗？

这是照代码举的例子。没给 12 月 10 号又找出个八小时来。

我就在测试用的 `RuntimeClockProbe` 里补了一道检查，JVM 默认时区得是固定的 UTC。MySQL 也要看连进去那个会话，看它报的时区、库里现在几点，跟 `UTC_TIMESTAMP(6)` 对不对得上。

补这几行的时候，我手头还有件事儿没干完。

先说好，我当时觉得这两件事儿互相不耽误。

接着跑刚才那 5 条。

编译没过。变量名写重了。

……我要的也不是这个 1。

改掉，还是刚才那个时区。

```text
ENVIRONMENT_INVALID JVM must use fixed UTC, found Asia/Shanghai
```

4 条过，1 个 Error，退出码 1。

哎，这回对了。

换回 UTC，5/5，退出码 0。

## 这次实际测到了哪儿

刚才说我手头还有件事儿。咱们把时间往回倒几分钟。

我事先给自己定了个数，最后这一组，连着过十轮。每回新起 Maven、测试上下文和隔离容器。

头两张成绩单。

```text
01    83/83
02    83/83
```

接下来该 03 了吧？

```text
assert source(repo)==original
```

外头跑这几轮的脚本退了。退出码 1。

我去对了一下，两回 Maven 退出码都是 0。

谁在我跑测试的时候改代码了？！

……

我。

我把两边的运行记录按时间排了一下。12 月 15 号，UTC。

```text
12:56:01.712    第 02 轮开跑
12:56:36.351        我另开了一趟，换成 Asia/Shanghai，跑那 5 条
12:56:52.940        5/5    Exit 0
12:57:23.500    第 02 轮跑完，83/83
```

中间缩进去的那两行，就是刚才那句「你倒是拦我一下啊」。

等第 02 轮跑到后面那几条 HTTP 测试，我顺手把拦 `Asia/Shanghai` 的检查补进去了。

那一轮早编译完了。我改的是源文件，Maven 跑着的还是改之前那一份。

你看，我说什么来着，互相不耽误吧。它跑它的，我改我的。

**耽误我数到 3 了。**

俩 83/83 都留着。等到时区错了真能拦下来，换回 UTC 那 5 条也过了，重新从 01 数。

12 月 15 号这次稳定性整改，最后交上去的是 `d39617e`。跟它前面的 `0ef3800` 对了一下，动了 7 个文件，全在 `src/test` 底下。其中还给三处 `Future.get()` 补了等待上限。Worker 选人的 SQL、领取条件、决策预算、秒杀的 Lua，都没改。

| 正式拿来数的 | 怎么凑的 | 结果 |
| --- | --- | --- |
| 每轮专项 | 开头那 59 条加 5 条，Redis 那 9 条加 8 条，再加 2 条时间检查 | 连着 10 轮，每轮 83/83 |
| 不挑测试，`mvn -B clean verify` | Surefire 460，Failsafe 220 | 3 轮，每轮 680/680 |
| 从交上去的版本独立克隆 | 先验时间，再跑专项 | 5/5，83/83 |

前一轮 R12 留下来的 665 条都在，新加了 15 条。上表里同一条过了多少回，都只算一条。

写这篇我回去核了当时的源码、测试 XML、日志和读回。这回没重新起容器跑测试。

当时用的是隔离的 MySQL 8.0.46、Redis 7.2.13。商家和做决策的模型，测试里都找了替身。那十轮拿 UTC 对过表，跑的时候防着电脑闲置睡眠，还在外头记了墙钟和单调时间。

还有一件事儿。上头我用手叫的 `poll`，不能拿去证明打成一个 JAR，定时任务自己就会跑。

明明都绿了，后来 F01、F02 还各留了一份单独的验收决定。两份上头都是这句。

```text
CLOSED — PASS WITH ACCEPTED EVIDENCE LIMITATION
```

F01，我把测试里抢跑给它抓着了，改了。12 月 10 号那 21 条，是不是条条都这么挂的？开头那个 67，给人让了路，后头那份活儿到底差在哪一步？没抓着。

F02，我知道那 8 回 Lua 都走到了 `-5`。我也拿真的 Redis 测了去早了、去晚了，它肯不肯扣库存。12 月 14 号究竟是哪头的钟怎么了？没抓着。

这两件事儿分开记。后来跑得再多，也没给我把那两天缺的数补回来。

## 面试的时候要是问到这个

> 同一组 59 条测试，三回过了 38、58、59 条。我按测试方法对了失败位置，发现不少测试在准备数据时手动轮询两次，就当业务推进了两步。Java 写可领取时间，MySQL 筛到期任务，真正领取时又比一次 Java 传入的时间。我让测试时钟领先 250 毫秒，两回轮询结束，头一份任务都没到点。后来用独立连接有界等待最新任务满足两边的时间条件，等待里只读，原来要轮询几次还调几次。停掉 Worker 验证原业务断言照样会失败。这个实验能证明原测试有问题，历史失败当时缺少配对读数，不能把每次失败都归到时钟上。

## 收束

我把开头那两份 XML 又打开了。

```text
04:08:54.704    workId=67 给人让了路

04:11:14.903    workId=67 给人让了路
04:11:14.927    caseId=17 查本地核销记录
```

我要不干脆这么改得了？

```java
Thread.sleep(24);
```

连睡多少毫秒我都有依据了，927 减 903，正好 24。

……等一下。

这 24 毫秒，我从哪份报告里减出来的？

**59/59 那份。**

再翻翻中间那份 29/29。也是 67 给人让路，也是 17 号案子，也是 47 号决策记录。

```text
04:10:29.755    workId=67 给人让了路
04:10:29.769    caseId=17 查本地核销记录
```

哎，照这份改，还能给我省 10 毫秒（笑）。

算来算去，我量的全是人家办成了那两回，前后两句日志隔了多久。

我想给它补个 24 毫秒的那份，底下连第二行都没有。

---

写完这篇，回头看一眼我那句 `dividedBy(4)`。

一秒钟，给我掰成四瓣儿。再往下，连差一微秒给不给领，我都测了。

到了最后做整体验收，我把 CouponFlow 打成一个 JAR，打开 Agent V1，想看看这一秒钟到了，Worker 自己会不会来上班。

它没来。

「没来上班」，我说得还挺客气。

我当时用的 Spring Framework 6.1.5。去翻启动日志，还没等我看 `poll` 跑没跑，先看见了它的名字。

```text
Encountered invalid @Scheduled method 'poll': Invalid fixedDelayString value "1s" - cannot parse into long
```

退出码 1。

**整个应用都没起来。**

我回去看我给它写的那一秒钟。

```java
@Scheduled(fixedDelayString = "${coupon.agent.v1.worker-poll-delay:1s}")
```

……

**我写的这一秒钟，人家没看懂。**

后来交上去那张成绩单，680 变成了 696。

多出来这 16 条，光给这个一秒钟，我就写了 4 条。

下篇咱们翻翻，从头一回说「我这套东西差不多能冻下来了吧」，到最后真给它打上 `baseline-v2`，我到底都验了些什么。
