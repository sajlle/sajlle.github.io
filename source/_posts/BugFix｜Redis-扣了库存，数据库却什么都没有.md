---
title: BugFix｜Redis 扣了库存，数据库却什么都没有
date: 2026-12-22 15:20:02
categories:
  - [BugFix]
  - [技术手记]
tags:
  - Redis
  - MySQL
  - Spring 事务
  - 分布式一致性
  - 集成测试
---

## TL;DR

- 我专门起了个 Java 进程，等它把 Redis 库存从 10 扣到 9，赶在第一条预约 SQL 执行之前，把它给杀了。重启以后，我在测试里断言库存还得是 9。
- 另外两次，我等预约和建单消息都插进了 MySQL，先卡着事务不让它提交。对账任务拿另一条连接去查预约，两次都查到 0 行。后来一笔建单成功，另一笔退了库存。
- 最后又走了一遍实际 HTTP 入口。四个多小时以后，预约 Hash 没了，库存还是 9。那份库存到实验结束也没退。

## 杀之前，我还专门看了一眼它活着没

{% post_link BugFix｜我的对账任务查了-1000-条，怎么还没轮到第-201-条？ 上一篇 %}写到最后，贴了这么一行。

```java
child.destroyForcibly();
```

今天把它前面几行也贴出来。

```java
snapshot("crash-paused-before-persist", h);
assertHeld(h);
noBusinessRows(h);

// 中间还有几条查 Hash 和 pending 的断言

assertThat(child.isAlive()).isTrue();
child.destroyForcibly();
```

先看一下 `assertHeld(h)`。

```java
void assertHeld(Hold h) {
    assertThat(f.stock(h)).isEqualTo("9");
    assertThat(f.quota(h)).isEqualTo("1");
    assertThat(f.pending(h)).isTrue();
    assertThat(f.marked(h)).isFalse();
}
```

库存扣了，配额占了，pending 里有这笔预约，回补完成标记没写。

再看 `noBusinessRows(h)`。换条连接去 MySQL 里查，跟这笔请求有关的预约、建单 Outbox、订单、券实例，四个 `COUNT(*)` 都得是 0。

好，都对。杀。

……

哎？

我在上一篇结尾说，进程挂了，Redis 库存是 9，MySQL 里什么都没有。

**我还没杀它呢，怎么就已经这样了？**

把当时留的两份记录拿出来，先挑几项看一下。

| 查什么 | 杀之前 | 杀之后 |
|---|---:|---:|
| Redis 剩余库存 | 9 | 9 |
| 用户已占配额 | 1 | 1 |
| 预约 Hash 里的状态 | `RESERVED` | `RESERVED` |
| pending 里这笔预约的 score | `1797249037654` | `1797249037654` |
| MySQL 预约 | 0 条 | 0 条 |
| 建单 Outbox | 0 条 | 0 条 |

第一列，我知道它活着。

第二列，我也知道它死了。

怎么知道的？

```java
assertThat(child.waitFor(10, TimeUnit.SECONDS)).isTrue();
```

我在父进程里等着呢（笑）。

对账任务手里有这个 `child` 吗？

## 我是怎么刚好把它杀在这儿的？

我这边做秒杀，用户来抢一张券，先去 Redis 里预扣一份库存。

假设这张券有 10 份，一个人抢了一份。剩余库存变成 9，这个人在这张券上已经占用的配额变成 1。

同一段 Lua 还会写一份预约 Hash，把预约 ID 放进一个叫 pending 的 ZSet，等后面建单。

Lua 执行完，Java 这边就开始组装预约对象和建单消息。

在 `VoucherServiceImpl.seckillAcquireVoucher` 里，往下翻一会儿，能看到这么几行。

```java
seckillReservationOutboxPersistenceService.persist(
        reservation,
        buildSeckillCreateOrderOutbox(reservationId, traceId, msg)
);
```

点进去。

```java
@Transactional
public void persist(SeckillReservation reservation, SeckillMessageOutbox outbox) {
    int reservationInserted = seckillReservationMapper.addOne(reservation);
    if (reservationInserted != 1) {
        throw new VoucherBizException(ErrorCode.DB_INSERT_FAILED);
    }

    int outboxInserted = seckillMessageOutboxMapper.addOne(outbox);
    if (outboxInserted != 1) {
        throw new VoucherBizException(ErrorCode.DB_INSERT_FAILED);
    }
}
```

第一条，往 MySQL 里写预约。

第二条，把「待会儿得发条消息去建单」这件事也记在 MySQL 里。这个就是前面说的 Outbox。事务提交了，后面再有个任务把消息发给 RabbitMQ。

所以用户刚抢完券，我一查订单表，没订单。

这有啥好奇怪的，消息可能还没发呢。

这回我往前挪了两张表。

**连那条准备让别人去建单的记录都没有。**

那我怎么知道，自己敲下去的时候，Redis 刚好已经扣完，MySQL 又刚好还没写？

靠手速？

我去翻了一下当时的测试，子进程那边居然还有这么一句。

```java
throw new AssertionError("Parent did not stop the child");
```

哈哈哈哈。

它还等着我来杀它呢。

这事儿是我给 CouponFlow 冻结第二版工程基线（Baseline V2）之前测的。上一篇翻那 200 条，这一篇杀进程，俩实验都归在同一项对账整改里，编号 R11。

我在 `ReconcileFairnessIT` 里用 `ProcessBuilder` 另外起了个 JVM。子进程里起 Spring，调项目里实际的抢券方法。父进程在外面单独查 Redis 和 MySQL。

两边约好了，在临时目录里碰两次头。

第一次在拼 Redis key 之前，预扣 Lua 还没执行。

子进程写个文件叫 `before`，把这次用的预约 ID、请求 ID 等几个值告诉我，然后等我回话。

我去看了一眼，库存 10，配额这个 key 还没有，pending 是空的，预约 Hash 也没有。MySQL 里那四张表，这笔请求都是 0 行。

行，往下走。

```java
in.writeBoolean(true);
in.flush();
```

第二次，子进程走到刚才那个 `persist`。两个 Java 对象都准备好了，方法体还没进去。

测试切面 `ReconcileProcessProbe` 在这儿拦了一下。把前面取参数的几行省掉。

```java
if (signals != null) {
    signal("held", current);
    release.await(45, TimeUnit.SECONDS);
    throw new AssertionError("Parent did not stop the child");
}
return call.proceed();
```

这回文件叫 `held`。

我在父进程里先对了一下，两次报上来的得是同一笔。

```java
assertThat(signal(child, dir.resolve("held"))).isEqualTo(h);
```

然后才有了开头那一串断言。

这里的 45 秒是留给父进程的上限。我要是磨磨蹭蹭一直不来，子进程等到头，自己就抛断言错误了。

实际这次，等它退出以后，日志里留下这么一行。

```text
R11 CHILD pid=45701 exit=137 phase=before-persist id=7583494205448760753
```

顺便说一下，前面那句 `waitFor` 我没敢省。[Java 21 的文档](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/lang/Process.html#destroyForcibly())里也提到了，`destroyForcibly()` 调完，紧接着去问它还活着没，短时间内还有可能给你回个 `true`。

要不然我在博客里写「杀完以后我又去查了一遍」。

你问我，查的时候它死了吗？

好家伙。

## 那你在 persist 外面套个 try catch 呗

套了。

前面贴 `persist` 的时候，我把外面几行拿掉了。

```java
try {
    seckillReservationOutboxPersistenceService.persist(
            reservation,
            buildSeckillCreateOrderOutbox(reservationId, traceId, msg)
    );
    // 返回「请求已受理」
} catch (DuplicateKeyException e) {
    // 重复请求另行处理
} catch (Exception e) {
    // 省略日志
    rollbackRedisHoldAfterPersistFailure(
            reservationId, userId, voucherId, dto.getRequestId(), e);
    // 后面继续抛业务异常
}
```

这里面还有个我以前写测试的时候挺容易干的事。

想测进程挂了怎么办，先往中间塞一句。

```java
throw new IllegalStateException("模拟宕机");
```

假设我把这句塞进 `persist`。

谁接住了？

```java
catch (Exception e)
```

然后呢？

它拿着刚才那笔预约的 ID、用户 ID、券 ID、请求 ID，调回补脚本去了。

等我在测试里一查，库存 10，配额 0，回补完成标记也有了。

这个「宕了机」的应用还挺热心，临走之前帮我把库存退了个干干净净（笑）。

可刚才 PID 45701 退出以后，谁来替它往下跑这个 `catch`？

哎，前面那个子进程，等满 45 秒还没等着我的话，它抛的什么来着？

`AssertionError`。

我刚才光顾着笑那句「你怎么还没来杀我」，差点没注意[它继承的是 `Error`](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/lang/AssertionError.html)。上面这个 `catch (Exception e)` 接不住它，自然也走不到这个 `catch` 里的回补。

这几句是我顺着代码往下看的。那天我下手挺快，没让它等满 45 秒。

我后来还真把「抛个异常」也单独跑了一遍。

这次我故意多等了一会儿。

等 MySQL 把两条 SQL 都执行完。

## 一边断言写进去了 1 条，一边断言查出来 0 条

这两个数是我在同一条测试里断言的。

还记得 `persist` 里的第二次 `addOne` 吗？

```java
int outboxInserted = seckillMessageOutboxMapper.addOne(outbox);
```

这回测试切面拦在了这个 Mapper 上。先让它把活儿干完。

```java
Object result = call.proceed();
if (pauseBeforeCommit || abortBeforeCommit) {
    assertThat(TransactionSynchronizationManager
            .isActualTransactionActive()).isTrue();
    assertThat(result).isEqualTo(1);
    inserted.countDown();
    assertThat(release.await(20, TimeUnit.SECONDS)).isTrue();
    if (abortBeforeCommit)
        throw new IllegalStateException("R11 abort before commit");
}
return result;
```

`result` 是 1，建单 Outbox 插入了 1 行。

预约那条呢？

它在前面。插入行数不等于 1，早就抛异常了，走不到这里。

那我把这两行都写进去了，又捏着不让事务提交。另一边收到 `inserted` 的信号，马上跑一次对账，再单独去查库。

```java
assertThat(probe.inserted.await(15, TimeUnit.SECONDS)).isTrue();
run("inflight-" + abort, probe.current);
noBusinessRows(probe.current);
assertHeld(probe.current);
assertThat(writer.isDone()).isFalse();
```

哎，眼熟不？

又是开头那两个方法。

```java
noBusinessRows(...);
assertHeld(...);
```

为了让对账任务恰好在这儿看一眼，我把测试里那个默认 30 秒的扫描门槛临时设成了 0。两次日志里打出来的 `ageMs` 都只有 3。没在这儿把一个数据库事务晾上 30 秒。

把这两次和前面杀进程那次放一块儿看。还是叫甲、乙、丙吧。跟上一篇借了三个名字，预约全换了（笑）。

这三笔用的券不同，各有 10 份库存。

把具体的 ID 和时间先挡住。三笔都在我按了暂停、还没让它们往下走的时候读。MySQL 都用独立连接去查。

| 查什么 | 甲 | 乙 | 丙 |
|---|---:|---:|---:|
| Redis 库存 | 9 | 9 | 9 |
| 已占配额 | 1 | 1 | 1 |
| 预约 Hash 里的状态 | `RESERVED` | `RESERVED` | `RESERVED` |
| pending 里有它吗 | 有 | 有 | 有 |
| 回补完成标记 | 无 | 无 | 无 |
| MySQL 预约 | 0 | 0 | 0 |
| 建单 Outbox | 0 | 0 | 0 |
| 订单 | 0 | 0 | 0 |

现在我提个需求。

查不到预约，说明建单失败了，麻烦把库存加回去。

给哪笔加？

先把甲放开。

```java
probe.release.countDown();
```

甲这次 `abortBeforeCommit` 给的是 `false`。刚才卡着的 Mapper 返回，`persist` 跑完，事务提交。

主线程拿到结果，再去查预约。

```text
RESERVED
```

然后我让 Outbox 的发送任务跑了一次。

```java
f.publish();
f.assertHold(h, true);
```

消息经过实际的 RabbitMQ，建单消费者收了，最后我拿着预约 ID、订单 ID 和用户 ID，去 MySQL 里关联查了一遍。

一张订单。

哎，刚才谁说建单失败了？

乙也放开。

这次 `abortBeforeCommit` 给的是 `true`。Outbox 的 SQL 已经执行了，测试切面在把那个 1 交回去之前，抛出了刚才那句 `IllegalStateException`。

MySQL 事务回滚。外面的 `catch` 接到异常，调用回补脚本。测试这边还得把异步线程里的异常取回来，确认最后抛到调用方的是 `VoucherBizException`。

丙呢？

丙就是我在 PID 45701 里做的那笔预扣。

表里抄的是开头那份「杀之前」。下一行怎么走，你已经知道了。

把各自后来的读数补上。

| 后来再查 | 甲，提交并建单 | 乙，抛异常 | 丙，杀进程 |
|---|---|---|---|
| MySQL 预约 | `ORDER_CREATED` | 0 条 | 0 条 |
| 建单 Outbox | `SENT` | 0 条 | 0 条 |
| 订单数 | 1 | 0 | 0 |
| Redis 库存 | 9 | 10 | 9 |
| 已占配额 | 1 | 0 | 1 |
| pending 里还有它吗 | 没了 | 没了 | 有 |
| 回补完成标记 | 无 | 有 | 无 |

写甲和乙的线程还在事务里面，外面的连接做普通 `SELECT`，看不到它俩没提交的那两行。[MySQL 的一致性读](https://dev.mysql.com/doc/refman/8.0/en/innodb-consistent-read.html)里讲过这个。丙就简单了，它压根儿还没执行那两条 SQL。

这段原理搁以前让我背，我大概也能背出来。

然后回过头来写对账，差点就想这么写。

```java
if (reservation == null) {
    // 预约没写进去，退库存
}
```

背得挺好，下次别背了（笑）。

有一句话我得给乙说清楚。

乙的库存从 9 变成 10，是请求线程进了 `catch`，拿着自己手里这笔预扣，调了{% post_link BugFix｜Redis-Lua-明明是原子执行的，为什么我的库存越回补越多？ 第二篇 %}里那段回补 Lua。MySQL 把两行插入回滚了，Redis 这份库存还得有人另外去加。

要是我在对账任务里看见 0 行就抢先给它退，万一碰到甲呢？

我刚在 Redis 里给别人腾出来一份，甲这边的事务照样可能提交，消息还能发出去，后面还能建出订单来。

这是顺着刚才那张表往下推的。实际测试里没给甲退。

## 那丙都死了，总能退了吧？

这回我知道丙死了。

我甚至还知道它死在哪一行前面。

于是我把 Spring 上下文重启了一次，跑了轮对账。去翻日志。

```text
sweep=1  rank=0  read=1  inspected=0  budget=200  more=false  outcomes={}
```

库存 9。

好，断言过了。

……

等会儿。

```text
read=1
inspected=0
```

这俩数刚在上一篇讲过。

**我费半天劲把 Java 进程杀了，重启以后想测对账任务会不会乱退库存。结果人家连这笔预约都还没检查。**

这轮我用的默认配置，预扣完才一秒多。pending 里是能读到它，往下走到这句就出去了。

```java
if (score > cutoff) break;
```

所以后面我又给测试里的这个 Bean 改了个值。

```java
ReflectionTestUtils.setField(task, "thresholdSeconds", 0L);
```

丙原来的 score 我没动。

光放一笔丙我还有点不放心。万一这任务让我改得一笔库存都退不了了，丙的 9 岂不是稳得很？

我在丙后面又放了一笔。

```java
var other = failed(122001, original.get("" + h.id()).longValue() + 1);
```

这个 `+ 1` 加的是 score，没去动那串 19 位的预约 ID（笑）。

另一张券，照样预扣一份。测试里通过 Mapper 把它的数据库预约改成建单失败，停在还没回补 Redis 的地方。跟上一篇排在第 201 条那位一样。

再跑 3 轮。日志里挑几列。

```text
sweep=2  read=2  inspected=2  outcomes={NO_DB=1, RECONCILED=1}
sweep=3  read=1  inspected=1  outcomes={NO_DB=1}
sweep=4  read=1  inspected=1  outcomes={NO_DB=1}
```

这回第一轮，两笔都看了。

独立去读 Redis。

| 查什么 | 丙 | 排在丙后面那笔 |
|---|---:|---:|
| 库存 | 9 | 10 |
| 已占配额 | 1 | 0 |
| 回补完成标记 | 无 | `1` |
| pending 里还有吗 | 有 | 没了 |

后面两轮，丙又被看了两次。原来的 member 和 score 都在，Hash 里的字段也一个没动。

对账任务到底看到了什么？

```java
SeckillReservation reservation =
        seckillReservationMapper.getByReservationId(reservationId);
if (reservation == null) {
    return Outcome.NO_DB;
}
```

就这么几行。

`NO_DB` 这个名字起得还有点容易让人误会。

数据库连得上，SQL 也执行完了。拿这个预约 ID 去查，没查到这一行。

再往前翻，甲和乙当时都打过这个日志。我把三条都找出来了。

```text
甲    reason=NO_DB    id=7583494128139259425    ageMs=3
乙    reason=NO_DB    id=7583494136729204017    ageMs=3
丙    reason=NO_DB    id=7583494205448760753    ageMs=1348
```

这里还差个东西。

甲乙才 3 毫秒，丙也才一秒多。你把门槛改成 0，当然能撞见还在写数据库的。

**那你把那 30 秒还给我。**

## 行。这回我从登录开始

前面是 R11 的集成测试。子进程里用测试身份调 Spring 的业务方法，没从验证码登录那儿一路走进来。对账也是测试里主动调的方法。

后来做最终工程验收，我把「预扣完进程挂了，重启以后怎么办」单拎出来，换一套全新的隔离环境又验了一次。这一项叫 FA05。

这回有个合成的普通用户，走本地发码、登录注册，准备一张库存 10 份的秒杀券。用户通过 HTTP 来抢。

```text
POST /v1/seckill/vouchers/843012/acquire
```

上次我在父进程里等着 `held`，收到信号以后动手。

这次我提前留了个文件，名字就叫 `halt-reservation-843012`。

测试切面拦在 `SeckillReservationMapper.addOne`，也就是往 MySQL 写预约的那一下。下面把日志和取参数的几行简写一下。

```java
if (Files.deleteIfExists(Path.of("halt-reservation-" + reservation.getVoucherId()))) {
    log("stop before database insert " + reservation.getReservationId());
    System.out.flush();
    Runtime.getRuntime().halt(76);
}
return jp.proceed();
```

只有给这张测试券留了文件，才走进来。文件也用掉了，后面重启不会拿着同一个开关再把自己干掉。

[这句 `halt(76)`](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/lang/Runtime.html#halt(int)) 一执行，后面那个 `jp.proceed()` 就没机会跑了。你给外面再套个 `finally` 也没用。

客户端拿到啥了？

```text
client disconnect RemoteDisconnected
```

连个 500 都没拿到。

这次进程退出码是 76。前面那个 137 是 R11 的子进程，两次实验、两笔预约。

我去查 pending。这次里面就一条。

```text
member    7584172269115539466
score     1797406911935
```

然后把应用重新启动。这个时候我没去调对账方法，等它自己跑。

以下时间都按 UTC 记。

```text
07:41:51.947    stop before database insert
07:42:23.062    reason=NO_DB    ageMs=31126    sweep=6
07:43:23.172    reason=NO_DB    ageMs=91237    sweep=18
```

30 秒还给你了。

又多送了你一分钟。

库存呢？

9。

### 等一下，上一篇你跟我说这个任务隔 5 秒跑一次

怎么两条告警隔了 60 秒还多了 110 毫秒？

我还特意回去看了一眼，两个 `sweep`，一个 6，一个 18。

中间那十来轮呢？

再看一下写告警的地方。

```java
long now = System.currentTimeMillis();
if (now < nextWarning.getOrDefault(reason, 0L)) return;
nextWarning.put(reason, now + Duration.ofMinutes(1).toMillis());
```

这里 Map 的 key 是什么？

```java
reason
```

我差点就给它看成 `reservationId` 了。

同一个对账任务刚为一笔预约打过 `NO_DB`，接下来这一分钟里又看见 `NO_DB`，哪怕换了个预约 ID，走到上面那句 `return`，也就回去了。

它照样查。省下来的是那行告警。

前面为了证明第 201 条能翻到，我一口气往前面塞了 200 条。

现在假设这 200 条全是 `NO_DB`，在同一分钟的限频窗口里挨个儿看完。

我要是指着一条告警说，挺好，今天就一笔。

剩下 199 位估计又得有意见了。

### 等会儿，那甲和乙怎么都打出来了？

我又把 R11 那两行翻了出来。这回把刚才省掉的时间、进程号和 `sweep` 补上。

```text
      时间（UTC）     PID
甲    11:50:19.721    45565    reason=NO_DB    sweep=1
乙    11:50:21.262    45565    reason=NO_DB    sweep=1
```

好家伙。别说一分钟了，连两秒钟都没到。只隔了 1.541 秒。

再看 PID。45565。还是同一个 JVM。

我差点就准备再给自己登记一个 Bug 了。

**怎么两回都是第一轮啊？**

往测试类上面翻了翻。

```java
@BeforeEach void start() {
    // ...
    restart();
    // ...
}
```

甲和乙用的是同一个参数化测试。传一次 `false`，让事务提交。传一次 `true`，让它抛异常。每次开跑之前，我都调了一遍这个 `restart()`。

再去看 `restart()`，它会重新起一个 Spring 上下文，从里面拿一个新的对账任务。

```java
task = f.app.getBean(SeckillRedisReconcileTask.class);
```

那刚才记着「一分钟之内别再打了」的那个 Map 放哪儿了？

```java
private String nextMember;
private long cutoff;
private long sweep;
private final EnumMap<Outcome, Long> nextWarning = new EnumMap<>(Outcome.class);
```

哎，`nextMember`，老熟人了。

上一篇讲过，重启一下，对账任务就忘了上次翻到哪儿了。往下数三行，连刚才哪一类异常已经告过警，它也给忘了。

甲那条告警打出来的时候，`nextWarning` 里已经记了一笔。可轮到乙，换了个 Bean，翻开自己的 `nextWarning` 一看，空的。

那要是让同一个对账任务连着查三次呢？

还记得丙吗？

往上翻，第 2、3、4 轮，轮轮都有 `NO_DB=1`。那是我开了 `DEBUG` 以后，每轮扫完打出来的统计。

我还特意把这三轮的日志都接了下来，找里面带 `reason=NO_DB` 的那行 `WARN`。

```java
assertThat(logs.list.stream().map(e -> e.getFormattedMessage())
        .filter(m -> m.contains("reason=NO_DB")).toList()).singleElement()
        .asString().contains("id="+h.id(),"score=","ageMs=");
```

`singleElement()`。

查了三回，只打了一条告警。

## 那我好歹还有个 Hash 啊

有。

而且这次还让我赶上了。

说回 FA05。第二次告警出来以后，我把这套测试应用停掉，停写留证。拿着 pending 里那串 ID 去翻预约 Hash。里面几个字段长这样。

```text
reservationId          7584172269115539466
voucherId              843012
status                 RESERVED
stock_held             1
user_acquired_held     1
```

用户 ID、请求 ID、设备 ID 也还在。跟刚才那次请求能对上。

用另一条连接去查 MySQL。按预约 ID 或请求 ID 查预约，按预约 ID 查建单 Outbox，拿建单消息 ID 去查 Inbox，再查订单、券实例和这个测试用户的支付记录。

我把当时 SQL 返回的那一行抄过来，给它补个表头。

```text
连接 ID    预约   Outbox   订单   券实例   Inbox   支付记录   MySQL 库存
112         0       0       0       0       0        0          10
```

Redis 库存呢？

9。

这个 10 和 9 我得多说一句。我这边 MySQL 的秒杀库存要到建单消费者那儿才去扣。

```java
int updated = seckillVoucherMapper.deductStockWithVersion(voucherId, version);
```

我连发建单消息的那条 Outbox 都还没写进去。MySQL 那边当然还是 10。

你要是觉得这就对上了，10 减 9 等于 1，把差的这 1 份加回去。

往前翻一下甲。

甲当时连事务都没提交，消息还没发，建单消费者也还没见着它。

假设这张券也只有甲一个人在抢，你拿这套减法去算，差几份？

也是 1。

### 还记得第一篇里那个 INDETERMINATE 吗？

写{% post_link 我本来在测-RabbitMQ-死信，结果发现-Redis-把两个订单预约-ID-变成了同一个（笑） 第一篇 %}的时候，我在后面给自己留了个问题。

> 至于为什么我明明亲手制造了这次进程中断，知道它是怎么来的，最后还要让系统给我返回一个 `INDETERMINATE`……

我这次先去看了眼，自己到底喂给那个脚本一份什么东西。

`scripts/inspect_legacy_holds.py` 是之前查历史预约 ID 碰撞时写的一个只读诊断脚本。给它一份离线快照，它就看这一份。这里拿它来核查刚刚在全新环境里造出来的这笔预扣。

我从当时的输入里挑了几项出来。

```json
{
  "writers_stopped": true,
  "inventory_complete": false,
  "rows": [
    {
      "id": "7584172269115539466",
      "db": null,
      "events": [],
      "history_complete": false,
      "orders": [],
      "outboxes": [],
      "stock": "9",
      "quota": "1",
      "marker": null
    }
  ]
}
```

前面那份 Hash 也传了，贴在这里太长，先省掉。

看到两个 `false` 了吧。

哎，你自己给它填了两个不完整，然后跑去问它，这份东西够不够我退库存？

这回我停了写入，抓到了这一笔的现场。拿着这个 ID 查了一圈，相关的业务记录没查到。

`events` 这个空数组，能翻译成「这笔预约从来没退过库存」吗？

我能签字的是，交给脚本的这份材料里，没有逐笔的预扣和释放流水。

至于那个文件是谁放的、这次进程在哪儿停的、为什么它走不到第一条 SQL，这几件事我知道。我还特意写了个测试切面才知道的。

可对账任务平时去查一笔预约，哪儿能每笔都给它配一个在旁边盯着的我。

再看脚本里判这一笔的几行。

```python
rid, db = row["id"], row["db"]
# ...
# 先默认记为 INDETERMINATE，后面再看证据
state = "INDETERMINATE"
if not canonical_id(rid) or not isinstance(db, dict) or db.get("id") != rid:
    reasons.append("MISSING_OR_CONFLICTING_RESERVATION")
else:
    check_identity(row, db, snapshot, reasons)
    # ...
```

我给的 `db` 是 `null`。

所以这一笔，连拿 Hash 跟数据库预约逐个字段对一下的那个 `else` 都没进去。

整批快照还要另外看，停写了没有，该核的库存有没有核全。我只交了这一笔，`inventory_complete` 也没法给它填上 `true`。

写这篇的时候，我拿冻结版本的脚本，把当时那份原始快照又读了一遍。下面摘几项，跟当时存下来的结果一样。

```text
这一笔    INDETERMINATE
原因      MISSING_OR_CONFLICTING_RESERVATION

这一批    BLOCKED
原因      QUIESCED_COMPLETE_SNAPSHOT_NOT_ATTESTED
          UNRESOLVED_RESERVATION

automatic_write    false
退出码              2
```

那我要是把整批材料都找齐了，一条阻断原因也没剩下呢？

脚本给这一批的结果就从 `BLOCKED` 换成了 `REVIEW_REQUIRED`。

轮到人来看了。`automatic_write` 还是 `false`，它自己不会去改 Redis。

有人可能看到这里，还在想，早知道抓紧点了。等你查的时候，Hash 都过期了吧？

我也想起这个事，特意把检查前后的 `PTTL` 又翻了出来。

```text
跑脚本之前    806351 毫秒
跑脚本之后    805695 毫秒
```

还剩十三分多钟呢。

**我是在 Hash 里两个持有标志都等于 1 的时候，拿到这个 `INDETERMINATE` 的。**

## 四个多小时以后，我又去查了一次

这次真没了。

| 12 月 16 日，UTC | 中断后，07:41:52 | 停写后，07:43:25 | 再查，12:27:26 |
|---|---:|---:|---:|
| 预约 Hash 的 PTTL，毫秒 | 898991 | 806351 | -2 |
| Redis 库存 | 9 | 9 | 9 |
| 用户已占配额 | 1 | 1 | 1 |
| 请求去重 key 的值 | `1` | `1` | `1` |
| pending 里还有那串 ID 吗 | 有 | 有 | 有 |
| 回补完成标记 | 无 | 无 | 无 |
| MySQL 预约、建单 Outbox、订单 | 都是 0 行 | 都是 0 行 | 都是 0 行 |
| MySQL 库存 | 10 | 10 | 10 |

[PTTL 返回 -2](https://redis.io/docs/latest/commands/pttl/)，查的时候这个 key 已经不存在了。具体哪一毫秒过期的，我没守在旁边看。

预约 Hash 在 Java 里给的时间是 15 分钟。

那怎么配额还在？请求去重的 key 也还在？

再往预扣 Lua 里翻几行。

```lua
local reqTtlMs = (endTimeMs - nowMs) + 3600000
-- ...
redis.call('SET', requestIdKey, '1', 'NX', 'PX', reqTtlMs)
-- ...
redis.call('PEXPIRE', reservationKey, reservationTtlMs)
redis.call('PEXPIRE', userAcquiredKey, reqTtlMs)
redis.call('ZADD',reservationPendingZsetKey,nowMs, reservationId)
```

你看挨在一起的两句 `PEXPIRE`，过期时间参数一个传的 `reservationTtlMs`，一个传的 `reqTtlMs`。

这笔预扣，预约 Hash 给了 15 分钟。请求去重和已占配额，算到活动结束再多一个小时。四个多小时以后去查，后面两个 key 都还剩二十个多小时。

pending 那个 ZSet 呢？

```text
PTTL    -1
```

这个 key 没设过期时间。里面那条 member 的 score 也还是 `1797406911935`。

现在假设我头一回看到这笔异常，就是中午 12 点 27 分。

我从 pending 里拿到了预约 ID，想看看谁抢了哪张券。

按预约 ID 查 MySQL，空的。

按预约 ID 查 Redis Hash，也空了。

刚才表里还有个请求去重的 key 嘛，拿过来看看？

```text
1
```

……

你们有没有发现，我在这里还偷偷占了个便宜？

**我都知道该去 GET 哪一个请求的 key 了。**

```text
seckill:req:<requestId>
```

这个 key 的后半截是请求 ID。pending 里那串 19 位的数是预约 ID。

我之所以还能在表里把这一行填出来，是因为请求是我发的，前面那份 Hash 我也早就抄下来了。

你要是只扔给我一个 pending 里的预约 ID，光靠它和那个值为 `1` 的 key，这俩怎么连起来？

第一篇我折腾了半天，终于把那 19 位数原封不动地存进去了。

这次一位都没丢。

光靠我刚才查的这几处，还是没把它跟请求 ID 连起来。

## 所以最后这份库存怎么办了？

还占着。

```text
OPEN / HELD
```

这种 Redis 里还占着库存和配额，数据库里又找不到对应预约的情况，我在项目里管它叫孤立持有。

说实话，要是题目就问我，这次专门留了个文件、执行到 `halt(76)` 的测试进程，有没有把那条预约插进去？

没有。

这事儿我敢答。

但凡以后扫出来一条 `NO_DB`，都能按我这次亲眼看见的过程给它退一份？

甲还在前面等我放行呢。

我最后给自己留的处理办法，第一步倒是挺有时效性的。

赶快把还在的东西抄下来。

先暂停受影响的业务或测试，把环境、实例、Redis 库、发现时间记清楚。原始 member 和 score 留着，Hash 还在就连字段带剩余时间一起留。请求去重、库存、配额、回补标记各自读一遍。脱敏保存快照，留好摘要，交给人核查。

再顺着请求和预约去翻订单、券、支付、Outbox、Inbox，核对有没有还在路上的消息，找之前实际占用、释放过的记录。

能把这份库存归到唯一一笔，查清它后来走到了哪儿、有没有退过、还有没有别的处理会回来动它，才谈得上另行确认怎么幂等恢复。

查不清就继续留着。不能看着库存少一份，直接敲个 `INCR`，再把 pending 删干净。

代价也很实在。

我这张测试券原来有 10 份。明明没给这个人建出订单，Redis 里也只剩 9 份可抢。

## 这次实际测到了哪儿

这篇翻了两次实验的记录。

```text
R11     400603c808128103bc3ae33f65ff36b97cd6b871
FA05    91a1a47dd587e80df758da4f8e0ab4496ddbc258
```

R11 的父子进程和事务提交前那两组，可以看 `ReconcileFairnessIT` 和 `ReconcileProcessProbe`。当时用 Testcontainers 起了隔离的 MySQL 8.0.46、Redis 7.2.13、RabbitMQ 4.2.5。

FA05 走了实际 HTTP 入口、测试进程中断、应用重启和默认后台调度。只在这次隔离实验的应用进程里装了拦截 Mapper 的测试切面。重启后等到了两次告警，停写留证。四个多小时以后的读数是再去查还留着的 MySQL 和 Redis，没让对账任务在这四个多小时里一直跑。

写博客时重新跑的是离线诊断。前面杀进程、查数据库和 Redis 的数字，用的都是当时的原始记录。

Baseline V2 最后在全新初始化、隔离、可重建的范围内接受了这个限制。那次我赶上了 Hash 过期前留证。换成一大批，能不能每一笔都赶上？人工多久接手？这两件事都没验证过。

真实历史环境里有没有过这样的库存占用，我也没有证据。

实验结束，隔离容器清掉了。删了容器也不算把这份库存退回去了。

## 收束

回头再看一眼开头的代码。

```java
assertHeld(h);
noBusinessRows(h);
assertThat(child.isAlive()).isTrue();
child.destroyForcibly();
```

假设我把最后一行挡住，问你，这个进程接下来会怎么样？

你大概会说，你把手拿开，让我看看下一行写的什么啊。

哈哈哈哈。

再看前面甲乙丙那两张表。

第一张，三笔库存都是 9，数据库里都查不到预约。第二张，甲建了单，乙退了库存，丙还在那儿占着。

我写测试的时候，随时都能从第一张表翻到第二张表。

中间还夹着几行我自己写的代码。

```text
甲    放行，接着往下跑
乙    放行，抛出 IllegalStateException
丙    child.destroyForcibly()
```

我知道接下来会发生什么。

我安排的嘛。

**可我当时想让对账任务只看第一张表，就把第二张表给我填了。**
