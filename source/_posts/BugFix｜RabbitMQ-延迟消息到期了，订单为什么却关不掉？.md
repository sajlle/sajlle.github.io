---
title: BugFix｜RabbitMQ 延迟消息到期了，订单为什么却关不掉？
date: 2026-12-26 14:13:06
categories:
  - [BugFix]
  - [技术手记]
tags:
  - RabbitMQ
  - 延迟队列
  - Jackson
  - LocalDateTime
  - 集成测试
---

## TL;DR

- 我给六张订单各发了一条超时消息。到点以后，Listener 收了六条，六次都正常返回了。队列空了。我特意留了一张没付钱的，等着看它怎么关单。连查都没查。
- 拿订单号去查失败记录，0 条。去掉 `WHERE`，六条。六条消息里都写着订单号，六条记录的 `order_id` 全是 `NULL`。
- 改完又下了六单。关单明细里有两条 `SUCCESS`，一共关了一张订单。还有一条消息躺在死信队列里。这回我给它过了。

## 我好像写过这篇博客啊

{% post_link BugFix｜我给支付回调做了幂等，为什么同一笔交易还能给两个人发券？ 上一篇 %}结尾，我去问了一下负责查支付结果的那个本地替身。

叫过你几次？

0 次。

我写到「队列空了」这几个字的时候，觉得有点儿眼熟，回博客里搜了一下。

好家伙，{% post_link BugFix｜AgentV0Bug：RabbitMQ测试「队列空了」，但事务还没提交～ 9 月 13 号 %}，连标题我都给自己起好了。

翻了翻，当时是我太着急了。人家事务还没提交呢，我看 RabbitMQ 队列空了，跑出去断言提交了几次。

```text
commitCount expected 1
actual 0
```

那两次我等了多久？

18 毫秒，26 毫秒。

这次我倒是挺有耐心的（笑）。

我把 12 月 16 号做 CouponFlow 最终验收时的记录翻出来了。验订单超时消息的这项叫 FA04。单独起的环境，重新从 HTTP 接口下了六单。上篇那条被我拒了的 202 号通知，就不劳烦它再来一趟了。

我平时给人家留 15 分钟付钱。做这个实验的时候给改成了 1 分钟。支付渠道在我本地模拟，建单、MySQL、Redis、RabbitMQ、消费消息的那套代码都真的跑了。

脚本等六条消息都进了延迟队列，先查一遍，停掉应用，再查一遍。RabbitMQ 一直开着。

```text
06:02:55.468   停应用前，delay 里有 6 条
06:02:56.375   应用开始关数据库连接池
06:02:56.747   应用停了，delay 里还有 6 条
```

我再把应用起起来，等消息到期。停着的时候和到期以后，各有多少条？时间都是 UTC，队列名省掉前面的 `q.coupon.order.timeout.`。

| 队列 | 06:02:56 应用停着，待取 | 06:04:18 待取 | 06:04:18 已投递未确认 |
|---|---:|---:|---:|
| delay | 6 | 0 | 0 |
| close | 0 | 0 | 0 |
| retry | 0 | 0 | 0 |
| dlq | 0 | 0 | 0 |

我还在 Listener 门口等着呢。给 `VoucherOrderTimeoutConsumer.consume` 加了个切面，进去之前打一下收到的正文，出来再打一句。

```java
log("listener "+new String(msg.getBody(),java.nio.charset.StandardCharsets.UTF_8));
Object r=call.proceed();log("listener returned");return r;
```

有个小细节。我搜 `listener`，搜出来 12 行。

差点儿又给它安上个重复消费的罪名。

六行正文，六行 `listener returned`。把订单号缩成后四位，跟数据库里这六张订单的到期时间对一下。

| 订单 | 订单到期 | 进 Listener | 晚了多少毫秒 |
|---|---|---|---:|
| 1226 | 06:03:51.142 | 06:03:53.187370 | 2045.370 |
| 5821 | 06:03:53.153 | 06:03:55.168167 | 2015.167 |
| 5822 | 06:03:53.175 | 06:03:55.202494 | 2027.494 |
| 5823 | 06:03:53.190 | 06:03:55.206578 | 2016.578 |
| 5824 | 06:03:53.204 | 06:03:55.208742 | 2004.742 |
| 5825 | 06:03:53.218 | 06:03:55.213674 | 1995.674 |

都到了。连来早了的都没有。

再等。到 `06:06:07`，我又去查了一趟。

六张订单里，原来有两张已经付过钱了。剩下四张待支付。

现在呢？

两张付过钱了。四张待支付。

关单明细 0 条。

我还专门给查支付结果的那个本地替身加了句日志。哪怕我安排它这次抛异常，也得先给我打了再抛。

```java
log("query "+trade+" "+answer);
if(answer.equals("TEMP"))throw new IllegalStateException("isolated temporary query failure");
```

六张单子的支付单号挨个儿搜过去，`query` 一行也没有。

我连给 5823 备好的那句 `NOTPAY` 都没用上。

这回要等谁提交事务啊？

## 这六张订单一张也没出错？

先挑一张。5821，我故意没给它送支付成功通知，想看看它到点能不能自己把钱查回来。

数据库里有张表，名儿起得挺明白的，`tb_voucher_order_timeout_fail_log`。

当时我把这张表的六行都存了下来。写这篇的时候拿这份结果离线筛了一下，条件写成 SQL 是这样。

```sql
SELECT message_id, order_id, fail_stage, manual_status
FROM tb_voucher_order_timeout_fail_log
WHERE order_id = 7584146765599735821;
```

0 条。

拿掉最后那个条件。哎，有六条。

我摘一条。

```text
message_id      ORDER_TIMEOUT_CLOSE:7584146765599735821:1
order_id        NULL
fail_stage      JSON_PARSE
manual_status   PENDING
```

等一下。

```text
ORDER_TIMEOUT_CLOSE:7584146765599735821:1
                    ↑
```

这不就在你脑袋顶上呢吗？

我又去看了一眼这条失败记录自己存下来的消息正文。摘几个字段，换个行。

```json
{
  "orderId": 7584146765599735821,
  "reservationId": 7584146757009801222,
  "messageId": "ORDER_TIMEOUT_CLOSE:7584146765599735821:1",
  "timeoutAt": 1797401033153,
  "timeoutVersion": 1,
  "attempt": 0
}
```

光这一行记录里，我已经找着三遍这个订单号了。单拎出来专门放订单号的那一列，空的。

### 那这个 NULL 是谁填的？

我。

```java
.setMessageId(resolveMessageId(message, msg))
.setOrderId(msg == null ? null : msg.getOrderId())
```

我觉得这句写得还挺严谨的，知道判空。

再往上找，看看 `msg` 是怎么传进来的。

```java
recordFailLog(message, null,
        VoucherOrderTimeoutService.CloseTimeoutResult.manual(failStage, reason),
        MANUAL_STATUS_PENDING,
        exception);
channel.basicAck(deliveryTag, false);
```

……

`message` 是 Spring AMQP 交给我的那条消息，正文的字节还在。发的时候我也往消息属性里放了 `messageId`，没读懂正文，还能从外头拿。

`msg` 是我打算拿这段正文转出来的 Java 对象，类型叫 `VoucherOrderTimeoutMsg`。

转出来了吗？

```java
VoucherOrderTimeoutMsg msg;
try {
    msg = objectMapper.readValue(body, VoucherOrderTimeoutMsg.class);
    normalizeMessage(msg);
} catch (Exception e) {
    recordPoisonAndAck(message, channel, deliveryTag, "JSON_PARSE", "订单超时消息JSON解析失败", e);
    return;
}
```

刚才传 `null` 的那几行，就在这个 `recordPoisonAndAck` 里。

关单呢？

```java
result = voucherOrderTimeoutService.closeByTimeoutMessage(msg);
```

在这个 `return` 下面。

所以那个切面老老实实打了六遍 `listener returned`。

我还特意去看了下 5821 的时间。

```text
06:03:55.168167   listener 收到正文
06:03:55.169      失败表 created_at
06:03:55.174967   listener returned
```

9 月份，我想等的那次提交，在我断言的时候还没发生。

这回我想等的那个方法，压根儿没进去。

## 我把这段 JSON 从头到尾看了好几遍

逗号有了，双引号也有了。

`orderId` 那么长，该不会是……

哎，我现在看见十九位的数，老想起{% post_link 我本来在测-RabbitMQ-死信，结果发现-Redis-把两个订单预约-ID-变成了同一个（笑） 第一篇 %}里那俩预约 ID（笑）。

把异常摘要展开。换一下行。

```text
MismatchedInputException:raw timestamp (1797401033153)
not allowed for `java.time.LocalDateTime`:
need additional information such as an offset or time-zone
(see class Javadocs)
```

它嫌弃的是那个十三位的。

我拿 Java 给它换算了一下。

```java
Instant.ofEpochMilli(1797401033153L)
       .atOffset(ZoneOffset.UTC)
       .toLocalDateTime()
```

```text
2026-12-16T06:03:53.153
```

往上翻，5821 那一行，订单到期时间。

一毫秒都没差。

那你怎么还读不出来呢？

我把中间那一行删了。你要是也想试试，下面这段故意写错的。

```java
Instant.ofEpochMilli(1797401033153L)
       .toLocalDateTime()
```

哎，连我也读不出来了。`Instant` 上哪有这个方法啊。

我刚才顺手替它选了个 UTC。

同一刻，按 UTC 看是早上六点零三分。按北京时间看，下午两点零三分。现在让你往下面这个字段里填。

```java
private LocalDateTime timeoutAt;
```

填 6 还是填 14？

我知道我这回 JVM、MySQL 会话都按 UTC 跑。可我递给 Jackson 的那个数里没写，`LocalDateTime` 自己也不带时区。我项目里这套 Jackson 读取逻辑，碰着这个裸数字就拒绝了。异常最后还很贴心地让我去看 [Javadoc](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/time/LocalDateTime.html)。

行。收的人不乐意猜，看看发的人是谁。

## 我明明用的也是 Jackson 啊

项目里有个类，叫 `OrderTimeoutMessagePublisher`。

你说巧不巧，我要找的就是发订单超时消息的人。

```java
byte[] body = objectMapper.writeValueAsString(msg).getBytes(StandardCharsets.UTF_8);
return new Message(body, properties);
```

收的时候用 `objectMapper`，发的时候也用 `objectMapper`。

我去找了下谁在调它。把两处调用摘出来。

```java
orderTimeoutMessagePublisher.publishRetryAndWaitConfirm(retryMsg)
orderTimeoutMessagePublisher.publishDlqAndWaitConfirm(msg)
```

一个发重试，一个往死信队列发。

头一条谁发的？

再去看 5821。拿刚才那个 `message_id`，去 `tb_seckill_message_outbox` 翻一下建单的时候准备发出去的正文。

| 我在哪儿翻的 | 读到的 timeoutAt |
|---|---|
| MySQL 订单表的 `timeout_at` | `2026-12-16 06:03:53.153` |
| MySQL Outbox 的 `payload_json` | `1797401033153` |
| Listener 一进门打的正文 | `1797401033153` |
| MySQL 失败表存的正文 | `1797401033153` |

六条 Outbox 都是 `SENT`。我按消息 ID 把六份正文一一对过了，解开 JSON 比字段，跟 Listener 收到的全对得上。

RabbitMQ 还没见着这条消息的时候，它就已经长这样了。

把 Outbox 里的消息往外发的 `SeckillOutboxRelayService`，取正文的时候干了这么点儿活儿。

```java
return new Message(outbox.getPayloadJson().getBytes(StandardCharsets.UTF_8), properties);
```

那往 Outbox 里写的人呢？

找着了。

```java
VoucherOrder timeoutOrder = voucherOrderMapper.getById(orderId);
createOrderTimeoutOutbox(timeoutOrder, msg);
```

叫 `SeckillVoucherConsumer`。

我找了半天的 Producer，写在了一个叫 Consumer 的类里。哈哈哈哈。

它刚消费完一条「帮我建个单」的消息，顺手又给这张订单留了条「到点了来看看他付没付钱」的消息。

我对这个到期时间还真挺上心。订单存进去，再查一遍。这几单都有到期时间，拿的就是 `order.getTimeoutAt()`。订单表用的是 `DATETIME(3)`，我还专门截到了毫秒。

```java
timeoutAt = timeoutAt.truncatedTo(ChronoUnit.MILLIS);
```

把它放进 `VoucherOrderTimeoutMsg`。写正文。

```java
.setPayloadJson(JSONUtil.toJsonStr(timeoutMsg))
```

……

Hutool。

### 等会儿，那 Hutool 怎么知道的？

前面我还在问 Jackson，早上六点，还是下午两点？

我给它的也是个 `LocalDateTime`，上头就写着 16 号早上六点零三分。它上哪儿给我算出来的 `1797401033153`？

我用的 Hutool 是 5.7.17。顺着[写 JSON 的地方](https://raw.githubusercontent.com/dromara/hutool/5.7.17/hutool-json/src/main/java/cn/hutool/json/serialize/JSONWriter.java)往下翻，翻到 [TemporalAccessorUtil.toInstant](https://raw.githubusercontent.com/dromara/hutool/5.7.17/hutool-core/src/main/java/cn/hutool/core/date/TemporalAccessorUtil.java) 里这么一句。

```java
result = ((LocalDateTime) temporalAccessor).atZone(ZoneId.systemDefault()).toInstant();
```

好家伙。

**收消息的那位不肯替我选。发消息的这位，早就替我选完了。**

它用的是 JVM 的默认时区。

我又去翻了一下当时起应用的命令。停之前、重启以后，两回都带着这么一句。

```text
-Duser.timezone=UTC
```

难怪我刚才顺手选了个 UTC，一毫秒都没差。

写到这儿，我把 5821 拎出来，又做了个小实验。没起 RabbitMQ，单独起了两个 JVM，一个用 `UTC`，一个用 `Asia/Shanghai`。还是项目里那个 `VoucherOrderTimeoutMsg`，两边填的到期时间一模一样。

```java
LocalDateTime.parse("2026-12-16T06:03:53.153")
```

前面我是拿着**同一个数**，问北京几点，UTC 几点。

这回倒过来。我两边都填**早上六点零三分**，让 Hutool 各写一个数给我看看。

| 发消息的 JVM | Hutool 写出的 timeoutAt | 我一律按 UTC 转回来 |
|---|---:|---|
| UTC | `1797401033153` | `12-16 06:03:53.153` |
| Asia/Shanghai | `1797372233153` | `12-15 22:03:53.153` |

头一行我还特意把整条消息跟当时存下来的 Outbox 正文对了一遍。每个字段都对得上。

第二行，往前跑了八个钟头。我再按上海时区读它，16 号早上六点零三分，又回来了。

表里最后一列是我自己拿 `Instant` 转的。把两个数原样交给刚才那个 Jackson 呢？

一个嫌我没给时区，另一个也嫌我没给时区。

12 月 16 号验收那会儿，六条消息都是在 UTC 下写的。这八个钟头，是我写博客的时候才给它折腾出来的（笑）。

### 那等它重试一次不就好了？

我也觉得挺合适的。头一条用 Hutool，重试用 Jackson。给我个机会，让我重发一遍。

看看我给「重试」写的第一句。

```java
int currentAttempt = msg.getAttempt() == null ? 0 : msg.getAttempt();
```

`msg` 呢？

刚才传了个 `null` 去写失败记录，写完 `return` 了。

所以我手里确实有个能把它发对的 Publisher。

**想用上它，得先把头一条读出来。**

## 我连测试都写了呀

翻了一下改之前的 `SeckillVoucherConsumerHappyPathTest`。建完单，我把要存的那条超时 Outbox 抓出来了。

```java
SeckillMessageOutbox timeoutOutbox = outboxCaptor.getValue();
assertThat(timeoutOutbox.getMessageId()).isEqualTo(VoucherOrderTimeoutMsg.buildMessageId(ORDER_ID, 1));
assertThat(timeoutOutbox.getExchangeName()).isEqualTo(RabbitMqConfig.EX_ORDER_TIMEOUT);
assertThat(timeoutOutbox.getRoutingKey()).isEqualTo(RabbitMqConfig.RK_ORDER_TIMEOUT_DELAY);
assertThat(timeoutOutbox.getStatus()).isEqualTo("PENDING");
```

消息 ID，对。交换机，对。路由键，对。待发送，对。

正文呢？

我跑去翻收消息的测试。`VoucherOrderTimeoutConsumerTest` 里头，这条消息是哪儿来的？

```java
return new Message(objectMapper.writeValueAsBytes(msg), properties);
```

我自己现写的。

拿收消息的那个 `objectMapper` 写的。

```text
建单的测试      生产代码把正文写好了  →  我没看
关单的测试      我要看正文了          →  我另写了一份
```

我看着这俩测试，想起上篇最后那个帮我填交易号的方法了。

怎么每回轮到我扮演对面那个人，我都这么体贴啊。

### 这回你俩传一下

我把 5821 的订单号、预约号、到期时间拎出来，塞进了 `OrderTimeoutWireTest`。版本号我特意填了个 3，原消息是 1。要是中途谁给我顺手填了个默认值，也能看出来。

还用个假的 Mapper 接一下要插进数据库的那一行。写这行的 `createOrderTimeoutOutbox` 用项目里的真方法。JSON 这边起了个很小的 Spring 上下文，加载 Boot 的 `JacksonAutoConfiguration`。

这回收的人就读刚才那行。

```java
var row = first(mapper);
var msg = mapper.readValue(row.getPayloadJson(), VoucherOrderTimeoutMsg.class);
```

除了核对消息归谁，我还加了两句。

```java
assertThat(msg.getTimeoutAt()).isEqualTo(DUE);
assertThat(msg.getAttempt()).isZero();
```

另一个测试，再拿这份正文转出对象，让项目里那个 Publisher 构造第一次重试的消息。除了 `attempt` 从 0 变成 1，别的都得一样。

```java
assertThat(mapper.readTree(retry.getBody())).isEqualTo(initial.deepCopy().put("attempt", 1));
```

改之前，两条都报 `raw timestamp`。第二条连重试消息都没来得及造。

改了哪儿呢？

```diff
-                .setPayloadJson(JSONUtil.toJsonStr(timeoutMsg))
+                .setPayloadJson(objectMapper.writeValueAsString(timeoutMsg))
```

这个类里本来就注入了 `ObjectMapper`。方法签名补了 `throws JsonProcessingException`，写不出来就把异常往外抛，外面建单有 `@Transactional(rollbackFor = Exception.class)`。挨着它那句写 headers 的 `JSONUtil` 我都没动。

这次 5821 在测试里写出来的到期时间长这样。

```json
{
  "timeoutAt": "2026-12-16T06:03:53.153"
}
```

还是那个早上六点零三分。我又让刚才那两个 JVM 都用 Jackson 写了一遍，再读回来。两回都是 `2026-12-16T06:03:53.153`。

这串字儿后面没带 `Z`。我约定了这套环境里大家都按 UTC 读写，没给 `LocalDateTime` 变出个时区来。

### 能不能把后头那 .153 给我去了？

我画这张表的时候真嫌它占地方。到了代码里，我可不敢给它省。

```java
if (command.getTimeoutAt() != null
        && effectiveTimeoutAt != null
        && !sameMillis(command.getTimeoutAt(), effectiveTimeoutAt)) {
    return CloseTimeoutResult.skipped("timeoutAt不匹配，旧消息失效");
}
```

拿 5821 推一遍。假如我给它改成个只写到秒的字符串，收的人也读懂了，给我读成 `06:03:53.000`。数据库里呢？`06:03:53.153`。

按这几行，哪怕晚两个钟头送来，照样跳过。它拿消息上的时间跟订单上的时间比，看看还是不是同一次到期。至于现在几点了，在这段下面才问。

我前面还琢磨，干脆教 Jackson 认一下那十三位的数，来了就按 UTC 转，行不行？

我把项目里的 `sameMillis` 原样拎出来，拿刚才上海时区写出来的 `1797372233153` 试了下。按 UTC 转完，再跟订单上的时间比。

```text
消息    2026-12-15T22:03:53.153
订单    2026-12-16T06:03:53.153
结果    false
```

后头那点儿 `.153` 我倒是给人家留得好好的。

**日子给人家换了。**

按上海时区还原，再比一回，`sameMillis` 就给我回了个 `true`。可光看这十三位，我上哪儿知道当时发消息的那个 JVM 用的哪儿的钟啊？

丢了那 153 毫秒，跟差了八个钟头，在这几行代码里倒是殊途同归，都得当旧消息跳过。

时间我真转了，`sameMillis` 也真跑了。往下跳过关单这一步，是我照代码推的。原来那六条在读 JSON 的时候就报错了，一条都没走到这儿。

改完初发正文，这次新加的 2 条，加上另外四个测试类里原有的 16 条，一共 18 条，全过了。

哎，写到这儿，我差点儿就想收工了。

可是，刚才这个新测试里连个 RabbitMQ 都没有。我上哪儿看一分钟以后消息去哪儿了？

## 这条消息正常走一趟，要死几回？

前面有个地方我一直没提。

5821 出错了，为什么 `dlq` 里一条都没有？

得把这几条队列画一下。还是拿刚才那套一分钟的配置。

```text
初发  →  delay  ── 待 60 秒，过期 ──┐
                                   ├──→  close  →  Listener
重试  →  retry  ── 待 60 秒，过期 ──┘
```

`delay` 队列后面接的什么？我把 `RabbitMqConfig` 里的几行贴出来。

```java
return QueueBuilder.durable(Q_ORDER_TIMEOUT_DELAY)
        .withArgument("x-message-ttl", Math.max(0L, timeoutMinutes) * 60_000L)
        .withArgument("x-dead-letter-exchange", EX_ORDER_TIMEOUT)
        .withArgument("x-dead-letter-routing-key", RK_ORDER_TIMEOUT_CLOSE)
        .build();
```

最后那个词，`CLOSE`。

消息在 `delay` 里待到过期，RabbitMQ 把它当死信，按我配的路由键往 `close` 送。我的 Listener 就在 `close` 上等它。`retry` 的出口也通这儿。这里用的是 RabbitMQ 的[消息 TTL](https://www.rabbitmq.com/docs/4.2/ttl)和[死信交换机](https://www.rabbitmq.com/docs/4.2/dlx)。

也就是说，我规规矩矩地关一张完全没出过毛病的订单，消息来的路上就已经当过一回死信了（笑）。

至于名字里真写着 `dlq` 的那个队列，谁往里送？

前面那句 `publishDlqAndWaitConfirm`，应用自己发。比方说这条消息我读懂了，去查支付，每回都告诉我结果未知，重试次数用完了，得留给人看。

5821 呢？连 `msg` 都没拿到。它走的是另一条路，记解析失败，`basicAck`，返回。

我这里没抓 ACK 协议帧。能对起来的是代码、六条落库的失败记录、六次返回和队列读数。多说一句，前面那个 `recordFailLog` 其实有个布尔返回值，写失败了能返回 `false`，解析失败这条分支没接。**这回六条都查着了。** 至于失败表也写不进去的时候能不能把证据留住，我可不敢拿这六条给它打包票。

再回头看 5821 那个 `1797401033153` 就特别有意思。

RabbitMQ 要让它在队列里待一分钟，读哪个数？

`60000`。

我的关单代码要知道这条消息说的是订单的哪一次到期，得读哪个数？

`1797401033153`。

前一个配在队列上。后一个躺在正文里。RabbitMQ 把前一个数用得明明白白，哪儿用得着先替我把后一个数转成 Java 对象啊。

所以前面那张表，我用「进 Listener 的时间」减「订单到期时间」，差了两秒上下。订单写好，Outbox 再发出去，消息才进队列。这两秒不能全算成 RabbitMQ 迟到的。

## 改完，再等一分钟

另外起一套干净的环境，还是那六种情况，重新下单。**下面换订单号了。** 没捞前面那六条出来改。

还是等应用停了，看 `delay` 里留着六条，再启动应用。没手动调 Listener。

这回我先去看 4828。跟前面 5821 一样，设定是这人付了，我故意不给他送通知。查单的本地替身那边给他备了个 `SUCCESS`。

```text
06:30:31.075      订单到期
06:30:33.137826   进 Listener
06:30:33.143446   query ... SUCCESS
06:30:33.175914   timeout ... success=false skipped=true retry=false
```

……

钱都查回来了，你给我个 `success=false`？

### 你问它干吗来了

我去翻关单明细，还真给我记了个 `SKIPPED`。

| 订单 | 关单结果 | 发生在哪一步 | 明细里记的原订单状态 | 原预约状态 |
|---|---|---|---|---|
| 4828 | SKIPPED | PAYMENT_SUCCESS_RECOVER | INIT | ORDER_CREATED |

再换个连接，直接去查订单、支付单、预约和券实例。

| 订单 | 订单状态 | 支付状态 | 预约状态 | 券实例 ID |
|---|---|---|---|---|
| 4828 | PAID | PAY_SUCCESS | ISSUED | 7584153895245447199 |

发了。

它是来**关单**的。查到人家已经付了，走支付成功的恢复流程，把券给人家发了。那关单这件事可不得赶紧给我跳过去嘛。

我要是对着第一张表断言「超时任务执行完了，这单还没付」，又得多写一篇博客。

### 那张真没付钱的呢？

9424。

先看这张单子的几行日志。去掉前缀，单号缩短，留着时间。

```text
06:30:35.211466   listener   9424   attempt=0
06:30:35.215829   query      ...    NOTPAY
06:30:35.215918   close      ...
06:30:35.237496   timeout    9424   success=true skipped=false retry=false
06:30:35.237920   lost response after successful close 9424

06:31:35.252021   listener   9424   attempt=1
06:31:35.263135   timeout    9424   success=true skipped=false retry=false
```

谁把它的返回值弄丢了？

还是我。

这次我没像{% post_link BugFix｜Redis-扣了库存，数据库却什么都没有 第四篇 %}那样把 Java 进程杀了。我给关单方法外头套了个切面，等它真干完了，拿到成功结果，指定这张订单，扔一次异常。

```java
if(result.isSuccess() && Files.deleteIfExists(Path.of("lost-result-"+msg.getOrderId()))){
  log("lost response after successful close "+msg.getOrderId());
  throw new IllegalStateException("isolated loss of response");
}
```

删的是我留在实验目录里的一个空文件，让它只捣一次乱。丢在关单服务把结果交还给 Listener 这一步。没去拔 RabbitMQ 的网线，也没模拟支付平台关完单以后断网。

这回 Listener 手里有 `msg`。关单方法往外抛了异常，它把这次记成 `CONSUME_TIMEOUT_MESSAGE`，让刚才那个终于有活儿干了的 Publisher 发一条 `attempt=1` 的消息去 `retry`。发布确认拿到了，再 ACK 手上这条。发不成走 `basicNack(deliveryTag, false, true)`，让原消息重新入队。两边的确认，RabbitMQ [分开讲的](https://www.rabbitmq.com/docs/4.2/confirms)。

隔了 `60040.555` 毫秒，同一个消息 ID，又来了一次。

我先去日志里数了数调渠道关单的那行 `close`。

光搜 `close` 还真能搜出来两行。往下一看，第二行是我自己打的 `lost response after successful close`。

真叫渠道替身去关单的，只有 `06:30:35.215918` 那一行。第二回连 `query` 都没叫。

又数了数关单明细里的 `SUCCESS`。

两条。

赶紧去看库存。

| 9424 | 到期前 | 头一回处理完 | 又来一回 |
|---|---:|---:|---:|
| MySQL 库存 | 9 | 10 | 10 |
| Redis 库存 | 9 | 10 | 10 |
| MySQL 已占配额 | 1 | 0 | 0 |
| Redis 已占配额 | 1 | 0 | 0 |
| Redis 回补完成标记 | 无 | 1 | 1 |

还好，没给我写成{% post_link BugFix｜Redis-Lua-明明是原子执行的，为什么我的库存越回补越多？ 第二篇 %}。

第二回进来，代码先对订单的到期版本、到期时间，时间对到毫秒，没到点也不让关。接着看订单，`CLOSED`。再看它那笔预约，也是 `CLOSED`。

那直接打个 `return`？

这里我还真留了点儿活儿。MySQL 里把单关了，Redis 里那份预扣退没退，得另外管。两边都读到 `CLOSED`，还要走 `finalizeRedisHoldAfterOrderClosed` 收一下尾。收完也能记一条成功明细。

这回我捣乱捣得比较晚，第一次库存就已经退好了。第二次回来，那两条 `SUCCESS` 的订单号一模一样。

要是拿条 SQL 数数成功记录，恭喜我，关了两次。

把库存从头到尾看一遍，退了一份。

## 还差四张，去哪儿了？

先把六张都列上。前面那位查支付结果的老兄，我又去问了他一遍。

| 订单 | 我给它安排的事儿 | Listener 收了几次 | 查支付结果 | 最后读到的预约 |
|---|---|---:|---|---|
| 4826 | 正常付钱，正常发券 | 1 | 没查 | ISSUED |
| 4828 | 付了，没给通知 | 1 | SUCCESS | ISSUED |
| 9423 | 头一次查的时候抛异常 | 2 | TEMP → SUCCESS | ISSUED |
| 9424 | 没付，关完单我把返回值弄丢了 | 2 | NOTPAY | CLOSED |
| 9425 | 每次都告诉它我也不知道 | 6 | UNKNOWN × 6 | ORDER_CREATED |
| 9426 | 券插进去了，后面出错了 | 1 | 没查 | ISSUED |

```text
Listener    1 + 1 + 2 + 2 + 6 + 1 = 13
查支付结果  0 + 1 + 2 + 1 + 6 + 0 = 10
```

头六条收完，`retry` 里实打实地躺了三条。9423、9424、9425，一人一条。

9423 头一次进来是 `06:30:35.107106`，第二次 `06:31:35.214367`。隔了 `60107.261` 毫秒。这回查着钱了，跟 4828 一样，给人家发券，关单跳过。

9425 又贡献了四次重试。七条重试的正文我都去对了。字段顺序、空格不管，按整数核对那两个长 ID，连同消息 ID、到期时间、版本号、`traceId`，跟各自的头一条都一样。就 `attempt` 往上加。

### 怎么还允许它查六次？

我配的上限是 5。第一次收到的时候，`attempt` 是 0。

| 9425 的 attempt | 查到什么 | 失败表怎么记 | 接下来 |
|---|---|---|---|
| 0、1、2、3、4 | 每回都是 UNKNOWN | 五条 RETRY_SCHEDULED | 各发一次重试 |
| 5 | 还是 UNKNOWN | MANUAL / PENDING | 发往 dlq，等人工核查 |

代码里，最后这回要记下人工待处理、往 `dlq` 发布并拿到确认，才给原消息 ACK。两步里有一步没办成，就 NACK 重新入队。

这轮走到这一步的只有 9425。`06:35:36` 看队列，`delay`、`close`、`retry` 都空了，`dlq` 有 1 条待取。我没把它捞出来再读一遍，靠的是这笔的失败记录、发布逻辑和队列读数互相核对。

9424 和 9425，我都没给它们送支付成功通知。

9424 查了一次，退了。9425 查了六次，没退。

一个说「没付」，一个说「不知道」。

再问五遍「不知道」，也凑不出一个「没付」来啊。

9425 的订单还在 `INIT`，支付单 `PREPAY_CREATED`，预约 `ORDER_CREATED`。没发券，库存 9，配额占着 1。我验到这儿。谁后来去核的、钱到底付没付，我手里没这个结果。

### 9426 连查都没查，哪儿来的券？

这张跟刚才那几张一块儿跑，翻的是同一份日志。它还兼了隔壁一项支付补偿实验的差事，编号 FA03。

我在人家把券实例插进去以后，故意让它出了一回错。

第一次读数据库，支付已经成功。券实例也有了，尾号 9432。预约上留着个 `instance_id`，空的。支付通知的处理状态 `FAILED`。

轮到超时消息，订单已经是 `PAID`，跳过。

那这个空谁填的？

| 我去看的时候 | 支付补偿任务 | 预约 | 预约关联的券 | 原通知处理状态 |
|---|---|---|---|---|
| 超时消息来之前 | PENDING | ORDER_CREATED | NULL | FAILED |
| 头六条都收完 | PENDING | ORDER_CREATED | NULL | FAILED |
| 06:31:36 再查 | SUCCESS | ISSUED | 9432 | FAILED |
| 06:35:36 再查 | SUCCESS | ISSUED | 9432 | FAILED |
| 把原通知合法重送一遍以后 | SUCCESS | ISSUED | 9432 | SUCCESS |

我又去翻了翻后台扫支付补偿任务的日志。

```text
06:31:00.027880   compensate begin
06:31:00.057741   compensate end
```

补偿任务那行记录上，`SUCCESS`，更新时间 `06:31:00.033`。我把预约关联的券实例 ID 跟出错那会儿已经插进去的那张对了一下。

```text
7584153637547409432
7584153637547409432
```

还是它。

我把原通知重送一遍，最后一列才变成 `SUCCESS`。再看发出去的四张券，还是原来那四张。

写到这儿，我发现我这篇里单一个「成功」，都得问好几遍。

谁成功了？

## 这次实际测到了哪儿

翻的是两轮隔离实验。出错那轮的代码是 `899b51a`，改初发正文那笔提交是 `c02e707`。实验都在 12 月 16 号做的，用的 RabbitMQ 4.2.5。写博客的时候我又把日志、当时查出来的表和代码对了一遍。没拿真金白银试。

- 前面那批跑出六条解析错误的实验是 `run2`。`run1` 读日志的时候文件还没建好，一单都没下就退出了。`run2` 给自己留了 185 秒，存了 232 次状态采样。脚本退出码 0，FA04 判了失败。
- 项目里另有个每分钟跑的关单兜底扫描，要等订单过期再满 5 分钟才够时间条件。拿 5821 算，得等到 `06:08:53.153`。我前面那次 `06:06:07` 的读数还够不着。能说的是这条消息没能触发关单，说它以后永远关不掉，我没测到。
- 改完那轮，六条初发进 Listener 的时间比各自订单到期晚 `2021.106` 到 `2113.401` 毫秒。389 次状态采样里没看见提前关单。两轮都把订单等待缩到了 1 分钟，重试还是 60 秒，没把默认的 15 分钟从头到尾再等一遍。
- 最终验收沿用了改完这批六单的记录，没把它又算一遍。修的是全新环境里往后写的消息。开头那六条，失败就失败了，没给它改正文，也没加个专门读旧时间戳的分支再送一回。

## 面试的时候要是问到这个

> 我碰到过一次，RabbitMQ 的延迟消息按配置到了关单队列，消费方法也正常返回，但查支付的调用一次都没发生。我按消息 ID 把 Outbox、Listener 收到的正文和失败记录串起来，发现初发用 Hutool 把到期时间写成了毫秒数，消费端的 Jackson 读不进 LocalDateTime。解析失败分支记完日志就 ACK，业务重试根本进不去。我把初发改用跟重试、消费一致的 Jackson 配置，让测试直接读生产方法写出的正文。再过真实队列，故意把一次关单成功的返回值弄丢，重试回来，渠道只关了一次，库存只退了一份。支付结果一直未知的那单，重试耗尽留给人工核查。

## 收束

我把两次查 RabbitMQ 的结果并排放了一下。只看这四条队列里还剩几条待取的。

| | delay | close | retry | dlq | 验收 |
|---|---:|---:|---:|---:|---|
| 改之前 | 0 | 0 | 0 | 0 | 没过 |
| 改完 | 0 | 0 | 0 | 1 | 过了 |

我九月份写那篇博客的时候，要是有人告诉我，再过三个月，我会坐在电脑跟前，等着死信队列里多出一条消息。

我肯定得问问他。

哪一条啊？

9425。

---

哎，我刚才把六张订单的订单号、预约号、券实例 ID 都翻了个遍。有一列我从头到尾没往表里贴。

`user_id`。

你们猜猜，改完以后这六张订单，一共几个人下的？

一个。

倒也不用夸我这个测试用户消费能力强。

我做下一项实验的时候，去注册了第二个。

发验证码，200。

拿着验证码去登录。

```text
HTTP 500
```
