---
title: BugFix｜我给支付回调做了幂等，为什么同一笔交易还能给两个人发券？
date: 2026-12-24 14:30:02
categories:
  - [BugFix]
  - [技术手记]
tags:
  - 支付回调
  - 幂等
  - MySQL
  - Spring 事务
  - 集成测试
---

## TL;DR

- 我在本地模拟支付，给同一笔订单连发了三次支付成功通知。三次都是 204，最后只发了一张券。这个测试，改之前就能过。
- 换两个用户，各下一单。两张支付单归同一个测试商户，我给它俩填了同一个平台交易号。两次 204，两个人一人一张有效券。第一张券发完了，我查了一圈，才送的第二条通知。连并发都没用上。
- 我还把实验倒过来做了一次。两个交易号，拿同一个通知 ID 来报。MySQL 很听话，通知表里只留了一条。券发了两张。

## 我这儿怎么还断言它等于 2 呢？

翻到一篇 3 月 15 号写的{% post_link 日常记录｜今天去公园整理了微信支付接入的流程，风大，我鼻涕直冒 日记 %}。

> 很冷，风大。我穿的薄。呆了一阵，把流程推到支付回调就收工了。

哈哈哈哈。

我还在下面说，本来打算把微信支付的流程画画图。

今天先从支付回调这儿接着画。

```text
收到支付成功通知
        ↓
    把券发给他
```

要是通知又来了一遍呢？

我当时给 CouponFlow 做第二版工程基线（Baseline V2），有一项专门验支付发券，编号 R10。我把里面一条测重复回调的断言拎出来，给 SQL 换个行。

```java
assertThat(f.count("""
        SELECT COUNT(*) FROM tb_pay_notify_record
        WHERE out_trade_no=? AND process_status='SUCCESS'
        """, p.trade())).isEqualTo(2);
```

同一个支付单号。通知表里，处理成功的记录。

我要两条。

再往上翻几行。

```java
assertThat(issued(p, tx)).isEqualTo(instance);
```

这句又生怕它多给我发一张。

哎，那我到底是嫌多还是嫌少啊？

我把改之前那轮测试的几组读数摘出来，重新数了一下。每一行是单独一组实验。

| 一组实验 | 通知表里处理成功的有几条 | 本地支付成功的有几笔 | 有效券有几张 |
|---|---:|---:|---:|
| 第一组 | 2 | 1 | 1 |
| 第二组 | 2 | 2 | 2 |
| 第三组 | 1 | 2 | 2 |
| 第四组 | 1 | 0 | 0 |

第一组过了。

第二组，三列好不容易对齐了。

挂了。

后面那两组也挂了（笑）。

先交代一下这张表里的「支付」。我在隔离环境里自己造的通知，走项目的本地模拟支付入口。没连真实微信支付，没收过谁的钱。表里说的支付成功，数的是我自己 MySQL 里 `PAY_SUCCESS` 的记录。

## 我连它是不是偷偷给我换了一张都查了

先准备一笔订单。

```java
Payment p = prepare(100701);
String tx = "R10-TX-1";
String payload = body(p, 101, tx);
```

`100701` 是券模板 ID。我给它备了 10 份库存。

`prepare` 里面有两句，{% post_link BugFix｜Redis-扣了库存，数据库却什么都没有 上一篇 %}让甲接着往下跑的时候贴过。

```java
f.publish();
f.assertHold(h, true);
```

Redis 预扣，预约和建单消息写进 MySQL，消息经 RabbitMQ 送到建单消费者。上回到这儿，查出一张订单，甲就可以下班了。

今天接着拿订单去调 `createAppPrepay`，拿回来一个 `outTradeNo`。后面我管它叫支付单号。订单还有自己的 `order_id`，先别把这两个号给我合一块儿了。

下面要来回换的，还有 `body` 里这两个参数。

```text
notifyId          101
transactionId     R10-TX-1
```

`101` 是这条通知的编号。`R10-TX-1` 是我让模拟支付平台报过来的交易号。

现在把拼好的那段 JSON 发两遍。

```java
int first = deliver(payload);
read("first", p);
long firstId = issued(p, tx);
int replay = deliver(payload);
read("repeat", p);
// ...
long instance = issued(p, tx);
assertThat(instance).isEqualTo(firstId);
```

`deliver` 用 MockMvc 把 JSON 送到 `POST /pay/callback/wxpay/mock`，接它的是 Spring 容器里的 `WxPayCallbackController`。`read` 另外拿数据库连接去查。`issued` 这个方法名字起得好像还要发一张，其实是我写来验收的（笑）。

它上来先查。

```sql
SELECT COUNT(*) FROM tb_voucher_instance
WHERE order_id=? OR request_id=?
```

得是 1。

再拿支付记录、订单、预约和券实例四张表做关联。用户、券模板、请求 ID、金额、有效期这些挨个儿对，最后把那张券的主键拿回来。

要是发了一张，删掉，重发一张，最后一数，还是一张。

所以我要看看两次拿回来的 `id` 是不是同一个。

第三次，换个通知编号。

```java
assertThat(deliver(body(p, 102, tx))).isEqualTo(204);
read("different-event", p);
assertThat(issued(p, tx)).isEqualTo(instance);
```

这是修之前那轮的读数。

| 发了什么 | HTTP | 通知表里谁处理成功了 | 预约上的 instance_id | 券数 |
|---|---:|---|---|---:|
| 还没发 | — | 没有 | NULL | 0 |
| 101 | 204 | 101 | `7583118739407634449` | 1 |
| 101 原样再来 | 204 | 101 | `7583118739407634449` | 1 |
| 102，还是那笔交易 | 204 | 101、102 | `7583118739407634449` | 1 |

这回知道开头那个 2 怎么来的了。

101 来了两次，我只记它一条。102 我也收到了，它说的还是这笔交易，我也处理完了。两条通知都能在表里找到，拿到手的券从头到尾就那一张。

到这儿我要是写一句「重复支付回调不会重复发券，验证通过」，后面就可以收工了。

三月份好歹还有个风大。

这次我在屋里坐着呢，再换一个参数吧。

## 这回换 p

```java
Payment owner = prepare(100702);
Payment other = prepare(100703);
String transaction = "R10-TX-OWNER";
```

我管第一笔叫 `owner`，第二笔叫 `other`。这俩人各抢了一张不同的券，都是 100 分，用的同一个测试商户。

```java
assertThat(deliver(body(owner, 201, transaction))).isEqualTo(204);
long instance = issued(owner, transaction);
read("tx-owner-before", owner);
read("tx-other-before", other);
unpaid(other);
```

哎，{% post_link BugFix｜我的对账任务查了-1000-条，怎么还没轮到第-201-条？ 第 201 条 %}，又见面了。

这回 201 是我自己填的通知 ID，跟上回排队那位没关系。

201 送完，第一位的券我拿到 ID 了。第二位呢，支付单待付，订单待付，预约 `ORDER_CREATED`，`instance_id` 还是空的，券实例查出来 0 行。

然后才轮到这一句。

```java
int result = deliver(body(other, 202, transaction));
```

再看一眼最后那个参数。

我连变量都没换。

把当时两次请求和响应的日志摘几列出来，时间按 UTC 记。

```text
11:33:38.568676   发   201   ORD2026-12-13ZPSDUVUX4A   R10-TX-OWNER
11:33:38.582414   回   204

11:33:38.679528   发   202   ORD2026-12-13M6DULAVC35   R10-TX-OWNER
11:33:38.695916   回   204
```

两次 204。

刚才不也都是 204 吗？往下查。

| 第二次回调以后 | owner | other |
|---|---|---|
| 用户 | 101702 | 101703 |
| 券模板 | 100702 | 100703 |
| 订单 ID | `7583118743702601752` | `7583118743702601755` |
| 支付记录主键 | `7583118743702601753` | `7583118743702601756` |
| 支付状态 | `PAY_SUCCESS` | `PAY_SUCCESS` |
| 交易号 | `R10-TX-OWNER` | `R10-TX-OWNER` |
| 预约状态 | `ISSUED` | `ISSUED` |
| 预约上的 instance_id | `7583118743702601757` | `7583118743702601758` |
| 查出来的券实例主键 | `7583118743702601757` | `7583118743702601758` |
| 券已生效、没过期吗 | 是 | 是 |

这俩券的 ID 就差 1。

写{% post_link 我本来在测-RabbitMQ-死信，结果发现-Redis-把两个订单预约-ID-变成了同一个（笑） 第一篇 %}的时候，我看到两个差 1 的 ID，再往下查，剩一个了。

今天我还特意去对了一下。

两张都在。

好家伙。

连我前面那句断言都过了。

```java
assertThat(issued(owner, transaction)).isEqualTo(instance);
```

第一位的券，确实还是刚才那张。主键没变，人没变，订单没变。

**我让它别再给这个人发一张。它给另一个人发了一张。**

## 我的唯一索引呢？

出事儿那版库里就有。

我去翻了翻那次从 `information_schema.statistics` 查出来的结果。三个表，主键先拿掉，光唯一索引还有这么几个。

| 表 | 唯一索引管的是谁 |
|---|---|
| `tb_pay_notify_record` | `(pay_channel, notify_id)` |
| `tb_payment_record` | `out_trade_no` |
| `tb_payment_record` | `success_order_id` |
| `tb_voucher_instance` | `request_id` |
| `tb_voucher_instance` | `(user_id, voucher_id)` |

第一行，201、202。

第二行，两个支付单号，刚才日志里贴了。

后面两行，两个人，两个模板，两次抢券，请求 ID 也各有各的。

中间还有个 `success_order_id`，我当初特意加的。翻到 Flyway 的 V45。

```sql
ADD COLUMN success_order_id BIGINT
GENERATED ALWAYS AS (
    CASE WHEN status = 'PAY_SUCCESS' THEN order_id ELSE NULL END
) STORED,
ADD UNIQUE KEY uk_payment_success_order(success_order_id);
```

支付成功，拿订单 ID 来占这个位置。

假设同一个订单有两笔支付记录，第一笔已经付成了，第二笔也想变成 `PAY_SUCCESS`，填进去的订单 ID 就撞了。

那我这两笔填的什么？

```text
7583118743702601752
7583118743702601755
```

谁也没撞谁。

再去找把支付状态改成成功的那句 SQL。

```sql
UPDATE tb_payment_record
SET status = 'PAY_SUCCESS',
    transaction_id = #{transactionId},
    updated_at = #{updatedAt}
WHERE id = #{id}
  AND status IN ('PREPAY_CREATED');
```

第一次更新之前，那笔支付单待付吗？

待付。

第二次呢？

也待付啊。我怕它没待付，还专门在上一行写了句 `unpaid(other)`。

两次更新的返回值也打出来了。

```text
writer=9    payment=7583118743702601753    updated=1
writer=9    payment=7583118743702601756    updated=1
```

都是 1。连「更新 0 行，再查查是不是已经付过了」那个分支都进不去。

我写这篇的时候，把当时留下来的 `tx-owner-after` 和 `tx-other-after` 两份读数拿出来，挑出支付成功的两行，又用 Python 数了一次。商户就这一个。

```python
from collections import Counter

print(Counter(p["order_id"] for p in pays))
print(Counter(p["transaction_id"] for p in pays))
```

```text
Counter({7583118743702601752: 1, 7583118743702601755: 1})
Counter({'R10-TX-OWNER': 2})
```

头一行的两个 1，我写了个数据库唯一索引，生怕哪个变成 2。

下面那行已经变成 2 了。

我压根儿没给它建唯一索引。

### 我记得我校验交易号了啊

还真校验了。在 `loadAndVerifyOrderForPendingPayment` 里，省掉异常的参数，留个判断。

```java
String recordTransactionId = paymentRecord.getTransactionId();
if (!isBlank(recordTransactionId)
        && !Objects.equals(recordTransactionId, dto.getTransactionId())) {
    // 报交易号不一致
}
```

我拿着 202 来的那个支付单号，找到第二位的支付记录。看它以前记过什么交易号。

`NULL`。

我又点回去看了一眼 `tx-other-before`。

就是 `NULL`。

我要找的那个 `R10-TX-OWNER`，这时候在第一位的支付记录里躺着呢。

**我怕同一张支付单前后报两个交易号。现在是两张支付单，前后报了同一个。**

## 那我给 transaction_id 加个 UNIQUE？

我先去找了找这个交易号是谁给的。

项目里写支付单的这条路，当时只接了一个渠道 `WECHAT`，用本地替身做实验。预支付的时候，服务端拿自己的配置填商户号 `mchid`，跟着预支付请求一起存进 `request_snapshot`。

刚才两位用的都是 `r10-local`。

我要挡住的事是，这个商户已经拿这笔交易给一张支付单入了账，怎么还能拿它给另一张也入一遍？

至于别的商户，拿过来一个长得一样的字符串，我有什么依据说人家也付过了？

所以 V45 留着，V53 在支付记录表上又加了一条。

```sql
ADD UNIQUE KEY uk_wx_merchant_transaction (wx_merchant_id, transaction_id);
```

商户号用生成列，从当初那笔预支付存下来的快照里取。

```text
$.wxPrepayRequest.mchid
```

回调说自己是哪家商户？

我这个模拟回调的 DTO 里连这项都没有。今天要是改了配置，也不能拿今天的商户号，回去替昨天那笔支付认领交易。

### 等一下，你刚才自己说的，第二笔还没付呢

没付的时候，`transaction_id` 是 `NULL`。

同一个商户，这会儿同时有十个人点进去准备付钱呢？

我放了两笔进去试。这一组单独测数据库迁移，用的合成支付记录，没走上面的抢券流程。

| 商户 | 交易号 | 状态 |
|---|---|---|
| merchantA | tx | PAY_SUCCESS |
| merchantB | tx | PAY_SUCCESS |
| merchantA | NULL | PREPAY_CREATED |
| merchantA | NULL | PREPAY_CREATED |
| NULL | NULL | CREATED |
| merchantA | previous | REFUNDED |

六条在 V52 里备好，跑 V53，六条都在。中间两条待付的也没打起来。[MySQL 的唯一索引允许有多个 NULL](https://dev.mysql.com/doc/refman/8.0/en/create-index.html)。

那我已经写成支付成功了，交易号还给个 `NULL` 呢？

光刚才贴的那行 `UNIQUE` 还真拦不住。V53 里还有个 `CHECK`，叫 `ck_wx_transaction_owner`。

```text
已支付，交易号给 NULL                          3819  (CHECK 约束违背)
已支付，交易号给空串或者全是空格              3819  (CHECK 约束违背)
有交易号，商户号缺了                          3819  (CHECK 约束违背)
merchantA 再用一次 tx                         1062  (唯一键冲突)
merchantA 再用一次 previous                   1062  (唯一键冲突)
```

最后一笔，我还特意挑了退过款的。

支付单已经标成退款了，这个交易号以前归谁，我还得认得。不能把号腾出来给下一张支付单用。

另外起了个 V52 的库，先把同一个商户、同一个交易号、两张不同订单的成功支付记录都放进去，再让 V53 来加这个唯一键。

```text
R10 UPGRADE rejected code=1062 constraint=uk_wx_merchant_transaction
```

迁移失败。前后两次 `SELECT *`，两行，逐个字段对完，一样。

先插进去的那个人以后就算他付了，后插进去的就算他没付？

我写 SQL 可没这本事。

### 把刚才那两个人再叫回来

重新起的隔离环境，订单、支付单和券实例的 ID 都重新生成了。还是让 201 先来，202 后到。

| 第二次回调以后，查第二位那一笔 | 修之前 | 修之后 |
|---|---|---|
| HTTP | 204 | 422 |
| 通知 202 | `SUCCESS` | `FAILED` |
| 支付记录 | `PAY_SUCCESS` | `PREPAY_CREATED` |
| 支付记录里的交易号 | `R10-TX-OWNER` | NULL |
| 订单 | 已支付 | 待支付 |
| 预约 | `ISSUED` | `ORDER_CREATED` |
| 券实例 | 1 张 | 0 张 |
| Redis 库存 / 已占配额 | 9 / 1 | 9 / 1 |
| MySQL 库存 / 已占配额 | 9 / 1 | 9 / 1 |

第一位原来的券还在。

第二位那条通知也在，里面明明白白写着 `R10-TX-OWNER`。可往他自己的支付记录里一查，交易号那一栏还是空的。

两张表各记各的。

你报了这个号，我收到了。要让我把它记到你这张支付单上，MySQL 不干。这里我只把撞到 `uk_wx_merchant_transaction` 的那个重复键异常认作交易归属冲突，留一笔 `TRANSACTION_ID_MISMATCH` 风控。别的重复键异常还得往外抛。

哎，券都没发，库存怎么还只有 9？

他那张订单还等着付款呢。刚才拒的是这次回调。我可没替他把订单也关了。

## 这下总不能再给两个人发券了吧？

我换了两个人，又把交易号也换了。

```java
deliver(body(owner, 301, "R10-TX-ORIGINAL"));
// 这里查了两笔订单
deliver(body(other, 301, "R10-TX-OTHER"));
```

`R10-TX-ORIGINAL` 和 `R10-TX-OTHER`，单拿刚才那个联合唯一键来管这两行，它连句话都不会说。

这回一样的是中间那个 `301`。

翻回修之前的记录。开头第三组，1、2、2。

| 查什么 | 第一位 | 第二位 |
|---|---|---|
| 用户 | 101704 | 101705 |
| 支付单号 | `ORD2026-12-13AP6NXDM536` | `ORD2026-12-13YB5H9TPD23` |
| HTTP | 204 | 204 |
| 支付状态 | `PAY_SUCCESS` | `PAY_SUCCESS` |
| 券实例 | `7583118735112667143` | `7583118735112667144` |
| 按支付单号查支付通知表 | 301，`SUCCESS` | 0 行 |

最右下角这个 0，我又去看了一下当时的 SQL。

```sql
SELECT pay_channel, notify_id, out_trade_no, transaction_id,
       trade_state, total_fee, process_status, error_code
FROM tb_pay_notify_record
WHERE out_trade_no=?
ORDER BY id
```

没加 `process_status='SUCCESS'`，失败的、处理到一半的，有一条算一条。

第二位，一条都没有。

那他这张券是哪儿来的啊？

我顺着第二个支付单号去搜日志，搜到一句我自己写的。

```text
支付通知流水已存在，按业务幂等继续处理，payChannel=WECHAT, notifyId=301, outTradeNo=ORD2026-12-13YB5H9TPD23
```

我还挺放心，还给它打了个 `INFO`。

### 已存在的那条到底是谁的？

支付通知表我也叫它 Inbox。这里先别跟建单消费者那张 Inbox 弄混了。回调进来，我先把收到的内容往 `tb_pay_notify_record` 里记一份。

```sql
INSERT IGNORE INTO tb_pay_notify_record
```

这个表有个联合唯一键，`(pay_channel, notify_id)`。

第一位进来，`(WECHAT, 301)`，插进去了。

第二位进来，又是 `(WECHAT, 301)`。[MySQL 碰到重复键，带了 IGNORE 的这次插入就跳过去了](https://dev.mysql.com/doc/refman/8.0/en/insert.html)。原来那行还好好地在那儿。

回头看旧代码。

```java
int updated = insertPayNotifyRecordInNewTransaction(payNotifyRecord);
if (updated == 0) {
    log.info("支付通知流水已存在，按业务幂等继续处理，payChannel={}, notifyId={}, outTradeNo={}",
            PAY_CHANNEL_WECHAT, notifyId, dto.getOutTradeNo());
}
```

注意这句日志最后一个参数。

```java
dto.getOutTradeNo()
```

继续往下，更新一下通知的处理状态，然后查支付单。

```java
PaymentRecord paymentRecord =
        paymentRecordMapper.getByOutTradeNo(dto.getOutTradeNo());
```

又是它。

```text
数据库里已经存在的那条 301      ORD2026-12-13AP6NXDM536
我在「已存在」后面打印的单号    ORD2026-12-13YB5H9TPD23
我接下来要去查的支付单          ORD2026-12-13YB5H9TPD23
```

我把这三行摆到一块儿才觉得这句日志好笑。

**「已存在」这三个字说的是第一位。逗号后面，我把第二位的支付单号给打出来了。**

后面拿着第二位的单号查，当然查得到。订单是他的，钱数也对得上，待支付。接着入账，发券。

所以最后第一位那条通知连改都没让人改掉，第二位的券也没耽误发。

### 那就拿已经存下来的那条出来对一下

现在这块儿是这么写的。

```java
if (updated == 0) {
    PayNotifyRecord original =
            payNotifyRecordMapper.getByNotifyKey(PAY_CHANNEL_WECHAT, notifyId);
    if (original == null
            || !Objects.equals(original.getOutTradeNo(), dto.getOutTradeNo())
            || !Objects.equals(original.getTransactionId(), dto.getTransactionId())
            || !Objects.equals(original.getTradeState(), normalizedTradeState)
            || !Objects.equals(original.getTotalFee(), dto.getTotalFee())
            || !Objects.equals(original.getCurrency(), payNotifyRecord.getCurrency())) {
        throw new VoucherBizException(ErrorCode.NOTIFY_ID_DUPLICATED);
    }
}
```

这次插入返回 0，我先按渠道和通知 ID 去查。连原记录都没找到，也不能凭这个 0 说一句「哦，老熟人」。

支付单号、交易号、规范化后的支付状态、金额、币种，一个个对。这里币种是本地协议固定的 CNY。项目里另一个模拟通知入口重发时会重新填 `successTime`，所以我没拿两整段 JSON 做字符串比较。

301 那两次现在回来 204、409。原来的 301 还归第一位，第二位的支付单没动，也没发券。

我还挺喜欢另一个测试最后多写的那几行。

两个线程在插通知表之前碰个头，同时来抢 `730`。一位拿 `TX-ONE`，一位拿 `TX-TWO`。两张订单。

那次跑出来是这样。按人排的，先别管哪个响应先回来。

| 支付单 | 通知 ID | 交易号 | HTTP | 手里的券 |
|---|---:|---|---:|---|
| 第一位 | 730 | TX-ONE | 204 | `7583122793856761963` |
| 第二位 | 730 | TX-TWO | 409 | 没有 |

两边都验完，给刚才拿到 409 的那位，单独再送一条。下面的 `winner` 是拿到 204 的那位在列表里的下标，0 或者 1。

```java
assertThat(deliver(body(orders.get(1 - winner), 731, tx.get(1 - winner)))).isEqualTo(204);
```

还是他，还是那张单，还是 `TX-TWO`。这次模拟平台给他自己一条新通知，编号 731。

```text
第一位    730    TX-ONE    7583122793856761963
第二位    731    TX-TWO    7583122793856761964
```

这次我还得回去查一下第一位，确认第一张券的 ID 没动。

现在几条通知处理成功？两条。几笔本地支付成功？两笔。几张券？两张。

哎，开头第二组不就长这样吗？

**这回 2、2、2，我给它过了。**

## 我把「继续处理」四个字删了行不行？

看到 301 那句日志的时候，我还想过一个省事的写法。

```java
if (updated == 0) {
    // 以前收过，直接告诉对面收到了
    return success();
}
```

这几行是我现在写的伪代码。

假设我真这么改了。301 第二次来，走到这儿就回去了，起码不会给第二个人发券。101 原文重送，回个 204，第一张券也还在。

来，看看第四组，1、0、0。

```text
通知 601
第一次回调    500

支付通知表    SUCCESS
支付记录      PREPAY_CREATED
订单          待支付
预约          ORDER_CREATED
券实例        0 张
```

我都给人家回了 500 了。

谁在底下给我写了个成功啊？

### 又是两条数据库连接

上篇我在事务提交之前把写预约的线程拦住，拿另外一条连接去查。

这次拦得再晚一点。

支付成功，订单改完，券也插了，预约上的 `instance_id` 都填完了。等到 Spring 要提交这个事务的时候，测试里注册的 `beforeCommit` 干了三件事。

```java
// 拿正在写的那条连接，查一遍
// ...
fault.run();  // 换一条连接，再查一遍
throw new IllegalStateException("R10 injected failure before payment commit");
```

这次我就想让它回滚，放心大胆地抛了个 `IllegalStateException`。上篇那个 Java 进程可以歇会儿了（笑）。

先看旧代码。抛异常前，两边各读了一遍。

| 查什么 | 写入连接 9 | 旁边看的连接 187 |
|---|---|---|
| 支付记录 | `PAY_SUCCESS` | `PREPAY_CREATED` |
| 订单 | 已支付 | 待支付 |
| 预约 | `ISSUED` | `ORDER_CREATED` |
| 预约上的 instance_id | `7583118739407634444` | NULL |
| 券实例主键 | `7583118739407634444` | NULL |
| 通知处理状态 | 这条查询没选这一列 | **SUCCESS** |

前面几行我还挺满意。

写的人看得见自己刚写的。另一条连接看不见。

最后一行怎么就看得见了？

去搜 `markNotifyAndReturn`。

```java
markNotifyTerminalStatusInNewTransaction(
        notifyId, toStatus, errorCode, errorMsg, LocalDateTime.now());
return result;
```

我当时起方法名还生怕别人看不懂。

`InNewTransaction`。

再点进去一层。

```java
transactionTemplate.setPropagationBehavior(
        TransactionDefinition.PROPAGATION_REQUIRES_NEW);
```

一开始收到通知，我怕后面处理出错，连人家发过来什么都给我回滚掉了。于是单独开个事务，把通知存下来。

等到处理完了，给这条通知写「成功」，我也单独开了个事务。

[Spring 里这个新事务可以自己提交](https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative/tx-propagation.html)。外面那个事务还在等我点头。里面这个写完 `SUCCESS`，已经走了。

所以 187 看得见。

然后我抛异常，外面那个回滚。HTTP 500 回来以后，拿独立连接再查，券没了，支付单又是待付，刚才那句 `SUCCESS` 还在。

这时候，把 601 原封不动再发一次。

我在旧日志里又搜到了那句话。

```text
支付通知流水已存在，按业务幂等继续处理，payChannel=WECHAT, notifyId=601, outTradeNo=ORD2026-12-13YL5WFGM4ZG
```

刚才看 301 的时候，我看见「继续处理」几个字，恨不得它赶紧停下来。

**到 601 这儿，幸亏它没停。**

| 旧代码，还是这条 601 | HTTP | 通知处理状态 | 响应回来后查得到的券实例 |
|---|---:|---|---|
| 提交前抛异常 | 500 | SUCCESS | 没有 |
| 撤掉那个故障，原文重送 | 204 | SUCCESS | `7583118739407634445` |
| 原文再送一次 | 204 | SUCCESS | `7583118739407634445` |

我把右边这一列挡住，只看 `SUCCESS`，你告诉我，哪一回把券发出去了？

顺带一提，表里最后一位是 5。前面连接 9 读到的最后一位是 4。

4 那张跟着事务回滚掉了。5 才是后来提交的那张。

### 「收到」这两个字可以先写

「办完」等我真办完了一起交。

收件和改成 `PROCESSING`，还是各自单独提交。正常发券这条路，最后写 `SUCCESS`，现在跟支付、订单、券实例、预约一起提交。业务处理中捕获的异常，需要另记失败的，等主事务回滚完再去记。

还是 601，还是在 `beforeCommit` 抛。重新起的这一套，我把写入连接那句 SQL 也补上了通知状态。

| 修完再来 | 写入连接 9，提交前 | 观察连接 194，提交前 | 500 以后独立查 |
|---|---|---|---|
| 支付记录 | PAY_SUCCESS | PREPAY_CREATED | PREPAY_CREATED |
| 预约 | ISSUED | ORDER_CREATED | ORDER_CREATED |
| 券实例主键 | `7583122750907088907` | NULL | NULL |
| 通知处理状态 | SUCCESS | PROCESSING | PROCESSING |

怎么最后一个格子没写 `FAILED`？

这个异常是我挑在业务方法已经返回、事务代理准备提交的时候抛的。方法里那个 `catch` 都走过去了。前面单独提交到哪儿，这时候就留在哪儿。

原文重送，204。再送一次，还是 204。两回查到的券都是 `7583122750907088908`，通知也到了 `SUCCESS`。

这次要是偷懒，见过 601 就给它回个成功，我那张尾号 8 的券找谁要去？

## 那你前面还拿 204 当成功看呢

我后来还翻到两句更别扭的。修完的版本里就有，挤在同一个 `return` 里。

```java
return markNotifyAndReturn(notifyId, NOTIFY_PROCESS_FAILED,
        recoveryResult.getErrorCode(),
        recoveryResult.getMessage(),
        new WxPayNotifyHandleResult()
                .setSuccess(true)
                .setIdempotent(idempotent)
                .setMessage("支付已成功，本地业务恢复已登记"));
```

第一行，`FAILED`。

第五行，`true`。

哎，我自己写的。我要是今天头一回看见，八成要过去把那个 `true` 改了（笑）。

这次换成 780。我让写券实例的 `addOne` 真跑，等它返回 1，再抛异常。预约那头还没来得及把这张券挂上去。

601 那次，业务方法都返回了。这回异常抛出来，还在方法里面，`recoverDownstreamIfPossible` 把它接住，去登记补偿了。

| 独立查什么 | 第一次通知以后 | 原通知再送一次 |
|---|---|---|
| HTTP | 204 | 204 |
| 支付记录 | PAY_SUCCESS | PAY_SUCCESS |
| 订单 | 已支付 | 已支付 |
| 券实例主键 | `7583122785266827351` | `7583122785266827351` |
| 预约 | ORDER_CREATED | ISSUED |
| 预约上的 instance_id | NULL | `7583122785266827351` |
| 这条通知处理得怎么样 | FAILED | SUCCESS |
| 补偿任务 | PENDING | PENDING |

第一次，收款在本地入了账，券也写进去了，后面的活儿没干完。留了风险记录，补偿任务也落下来了。收款既然已经入账、也有补偿兜底，就不用让上游一直重试了。这种情况，按我这个本地接口的约定，Controller 可以回 204。

问这一条通知有没有把整件事办完？

没有。`FAILED`。

再来一遍，先拿订单上的请求 ID 去找。

```java
VoucherInstance instance =
        voucherInstanceMapper.getInstanceByRequestId(order.getRequestId());
```

找到了。核对归属，拿这张券把预约补齐。

前面 601 那张，重试的时候得重新发。780 这张，重试的时候你要是敢再发一张，我就得再写一篇博客了。

这组没开后台扫描。重送完再查，补偿任务还是 `PENDING`。谁把预约补齐的，得记在刚才那次通知重送头上。

那要是连补偿任务都没登记上呢？

还真试了。另起一笔 850，插完券打断一次，登记补偿任务的时候再让登记事务回滚。

改到一半那版，任务 0 条，回了 204。这条测试把我又给拦下来了。

后来补偿登记也得查，拿任务去重键和支付记录主键，确认真有对应的恢复任务。登记失败要把异常往外抛。再测 850，第一次 500，支付单待付，没券，通知 `FAILED`。撤掉故障重送，204，一张券。

我翻完这几组，把开头那张表又加了一行。

```text
通知表里处理成功的有几条    本地支付成功的有几笔    有效券有几张
           0                        1                    1
```

780，第一次。

这行也过了。

## 最后，把一模一样的那条同时发两遍

题目里那俩人，老老实实排着队，已经能领到两张券了。

那我一开始担心的并发重复通知呢？

也挂了。

倒是没多发券。这回换了种挂法。

同一张支付单，同一笔交易，连 JSON 都是同一个 `String`。通知编号 501。

```java
var a = workers.submit(() -> deliver(json));
var b = workers.submit(() -> deliver(json));
```

光这两句我还不太放心。万一等第二个线程干活儿，第一个都下班了呢？

测试切面拦在 `markPaySuccessIfPending`，就是前面那句把待付改成已支付的 `UPDATE`。把两边的数据库连接号记下来，等到齐了再往下跑。

```java
if (gate != null) {
    writers.add(id);
    gate.await(10, TimeUnit.SECONDS);
}
Object affected = call.proceed();
```

`gate` 是个 `CyclicBarrier(2)`。两个线程的结果也都要拿，分别限时 20 秒。

| 501 原文并发 | 修之前 | 修之后 |
|---|---|---|
| 连接 9 更新了几行 | 1 | 0 |
| 连接 10 更新了几行 | 0 | 1 |
| 两个响应 | 204、409 | 204、204 |
| 券数 | 1 | 1 |
| 风控表 | `PAYMENT_STATUS_ILLEGAL` | 0 条 |

两轮各用各的库。也巧，俩连接号还换了个输赢。

改之前，更新到 0 行的那位，代码里有一句回查。

```java
PaymentRecord latest =
        paymentRecordMapper.getByOutTradeNo(dto.getOutTradeNo());
```

变量名，`latest`。

我连名字都给它起好了，最新的。

可刚进这个方法的时候，我已经用同一张支付单号查过一次了。两边都得先看见待付，才走得到我放的那个栅栏。

按 InnoDB 默认的 `REPEATABLE READ`，同一个事务里前面普通查询读过的快照，后面再做一致性读，还能接着用。另一边已经把待付改成成功了，我这边带条件去更新，更新不到。回头普通 `SELECT` 一查，还可能看见原来的待付。[MySQL 文档里讲一致性读的这一节](https://dev.mysql.com/doc/refman/8.0/en/innodb-consistent-read.html)，上一篇我还贴过。

这次的日志里有两条连接的更新行数、响应和最后留下来的风险记录。没把旧代码里那个 `latest` 对象整个打出来。上面这段是对着读写顺序和隔离级别推的。

后来只把这个回调方法的事务改成了 `READ_COMMITTED`。

```java
@Transactional(rollbackFor = Exception.class, isolation = Isolation.READ_COMMITTED)
public WxPayNotifyHandleResult handleMockPayNotify(MockWxPayNotifyDTO dto) {
    // ...
}
```

再做一致性读，可以用一份新的快照。查到别人已经提交的成功支付，还得把支付单号、交易号、金额、状态对一遍，接着看订单和发券到底走到哪儿了。

所以修完以后，那个 0 还在。

我压根儿没指望两个线程都能把同一行从待付改成已付。

又给它凑了几对，换着来。下面都是修完那轮的，响应放在一起看，没规定哪个线程先回来。

| 同时送进来的两条通知 | 两个响应 | 这两条跑完以后有几张券 |
|---|---|---:|
| 501、501，原文相同 | 204、204 | 1 |
| 740、741，同一单、同一笔交易 | 204、204 | 1 |
| 710、720，两张订单抢同一商户的同一笔交易 | 204、422 | 1 |
| 730、730，两张订单、两笔交易抢一个通知 ID | 204、409 | 1 |

最后一行，停在我还没给第二位送 731 的时候。

四组。

假设我只在最后查一下券数。

```java
assertThat(count).isOne();
```

好省事儿啊，四个测试连断言都能共用（笑）。

顺便把旧版 501 那个 409，还有那条凭空多出来的风控记录，一块儿放过去了。

## 这次实际测到了哪儿

```text
修之前    6a16fa598aad093861f0ed0c0dd7cfbd6ac8277c
R10       9451e0cbd39245498d0e2f564e385ea50a69de40
```

上面修之前那几组，取的是同一轮 `PaymentIssuanceIT`。6 条里挂了 4 条。前面单独试正常支付也跑过一轮，没拿那轮的 ID 往这里拼。850 第一次回 204 那个，单独记在修到一半的版本上。

修完的支付专项，`PaymentIssuanceIT` 19 条，`PaymentOwnershipMigrationIT` 2 条，都过了。R10 第一次跑全量，旧测试数据里漏了商户快照，挂了 11 条。补上合成测试数据以后，第二次完整回归 639/639。

这篇用的 MySQL 8.0.46、Redis 7.2.13、RabbitMQ 4.2.5，都是当时 Testcontainers 起的隔离环境。写博客的时候，我重新读了当时的日志和逐笔快照，核了两版代码，又把几组数单独算了一遍。没重新跑支付回调。

`POST /pay/callback/wxpay/mock` 走的是 MockMvc 的 `standaloneSetup`，接了项目的 Controller、异常处理和带事务代理的业务 Bean。外面的支付渠道用本地替身。没跑公网回调、商业验签和真实资金结算。那两张券是真的写进了测试库，不能拿它俩推出来现实里谁少收了一笔钱。

V52 那几组是隔离库里专门造的数据。Baseline V2 只支持全新初始化。真有旧账冲突，不能拿这里的迁移实验当成已经给它处理过了。

## 收束

再看一眼我那条日志。

```text
支付通知流水已存在，按业务幂等继续处理
```

写这篇的时候我在修之前那轮 `PaymentIssuanceIT` 的日志里搜了一下「按业务幂等继续处理」。把每行里的 `notifyId` 抄下来，按打印顺序排。

```text
301
601
601
101
501
```

301，该拦。我拿了第一张单的通知编号，去给第二张单报支付成功。

挨着那两个 601，连通知原文都一模一样。头一个 601 打这句话的时候，上次事务回滚了，券还没发。紧接着那个 601 再打这句话的时候，券已经发好了。

101，原文重送。501，两个线程一块儿送。

反倒是题目里那笔交易，给两个人各发了一张券的那两次。

我在这五行里找了半天。

201 呢？202 呢？

**一次都没打。**

201 头一回来，202 也是头一回来。

我又想起三月份从公园回来，打算画的那张图了。

```text
通知 201  →  第一张支付单  →  第一张订单  →  第一位的券
通知 202  →  第二张支付单  →  第二张订单  →  第二位的券
```

要是顺着第一行把整条流程再描一遍，我连券的主键都不会给他换。

这回我把第一行的交易号，填到了第二行。

还有个事儿，写到这儿我才想起来去翻。

我项目里有两个名字特别像的 Controller。前面做实验，走的是 `WxPayCallbackController`。还有个 `MockWxPayNotifyController`，方便我本地调试用的。我只要告诉它支付单号，它自己就能帮我拼一条支付成功通知。

我去看了一眼，它帮我填的交易号是什么。

```java
private String buildMockTransactionId(String outTradeNo) {
    return "MOCK_TX_" + outTradeNo;
}
```

……

把开头那两张支付单的单号代进去，按这句代码拼一下。

```text
MOCK_TX_ORD2026-12-13ZPSDUVUX4A
MOCK_TX_ORD2026-12-13M6DULAVC35
```

我要是一直让它帮我填，哪怕把这两个人的单子来来回回点上一下午，我也凑不出刚才那组数据。

换一张支付单，交易号就得跟着换。改之前我还真写过这么一行代码。

**写在我自己扮演支付平台的那个方法里了。**

---

哎，前面 202 被拒了以后，我好像还留了一张待支付的订单，库存也没退。

这人要是一直不付呢？

按我设计的流程，建单的时候往 Outbox 里写一条超时消息，发到 RabbitMQ。到点了，查一下支付结果，该关单就关单。

后来做最终验收，另外起了套环境，我还真在那儿等了一回。

发了 6 条。到点以后，Listener 收到了 6 条。再去看队列，空了。

我去问了一下负责查支付结果的那个本地替身。

叫过你几次？

0 次。
