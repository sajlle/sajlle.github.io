---
title: BugFix｜我本来在测 RabbitMQ 死信，结果发现 Redis Lua 把两个订单预约 ID 变成了同一个（笑）
date: 2026-12-19 09:22:40
categories:
  - 技术手记
tags:
  - Redis
  - Java Long
  - Lua number
  - IEEE 754
---

## TL;DR

- 预扣 Lua 先对预约 ID 做了 `tonumber`，再 `tostring` 写进 pending。两个只差 1 的 19 位 ID，最后写成了同一个 member：`7.5819805086497e+18`。
- 新写入的修法：ID 当字符串原样传到底，不转数字。
- 旧数据已经无法判断归属，Baseline V2 只支持全新初始化（`CLEAN INITIALIZATION ONLY`），阻断带存量的直接升级。

## 一条怎么都能过的断言

我在验证一笔秒杀预约失败之后，库存有没有回补。

其中有一个判断，简化成断言大概长这样。

```java
assertThat(redis.opsForZSet().score(pendingKey, reservationId.toString())).isNull();
```

这条断言能过。

但库存断言没过。

```text
expected: "10"
but was: "9"
```

我就纳闷了。pending 都没了，库存怎么还没加回来？

于是我把观察点往前挪了一下。回补先别动，预扣刚结束的时候，拿原来的预约 ID 查一下。

还是 nil。

好家伙。

合着我这个断言，回不回补都能过。

为啥？因为预扣的时候，Lua 对预约 ID 做了一次 `tonumber`，写 pending 的时候又做了一次 `tostring`。我拿着 Java 生成的原始 ID，从头到尾都查不到它。

而且拿两笔不同的预约去预扣，最后写进 ZSet 的 member 居然一模一样。

新预约好修，把这几个 ID 当字符串传到底就行了。

旧预约怎么办？

最后我决定阻断带存量的直接升级。

下面说说为啥。

## 症状

我这边秒杀是先在 Redis 预扣库存、占用户配额，再异步建单。

预扣成功的预约会登记在一个叫 pending 的 ZSet 里，member 是预约 ID，score 是通过 Redis `TIME` 取得的毫秒时间戳。

建单最终失败了，就得把这笔预约占的库存和配额退回去。

最近我在给自己的交易系统做 Baseline V2 冻结前的整改，把不同的整改事项编了号。后文出现的 R01、R06、R08 这类 Rxx 都是这次整改里的内部编号，FA05 是最终验收里的实验编号。

发现这个问题的时候，我正在做 R08，验证 RabbitMQ 的毒消息、重试、死信队列和失败收口。

先看当时在隔离环境里造出来的两笔预约。为了方便看，后面把它俩叫 A 和 B。

```text
MySQL
A    7581980508649684995
B    7581980508649684996

Redis Hash key
A    seckill:reservation:7581980508649684995
B    seckill:reservation:7581980508649684996

Redis Hash 里面存的预约 ID
A    7581980508649685000
B    7581980508649685000
```

看到这里已经挺奇怪了。

同一个 Hash，key 上写着我叫 4995，点进去一看，我叫 5000。

再把 pending 这个 ZSet 整个捞出来，所有的 member 如下。

```text
7.5819805086497e+18
```

没了。

就这一条。

再看看这两笔预约最后怎么样了。

为了测试不同的消费失败场景，我给 A 和 B 分别注入了一次和三次临时读取故障。两笔预约对应不同的用户和券，各自的初始库存都是 10。

A 第一次消费失败，第二次成功，订单建出来了。

B 连续失败三次，进了死信队列，DLQ 消费者也正常返回了。

然后我把数据库和 Redis 的状态拉出来一看。

| 查什么 | A（4995） | B（4996） |
| --- | --- | --- |
| MySQL 预约状态 | `ORDER_CREATED` | `FAILED` |
| 主队列消费次数 | 2 | 3 |
| 死信队列消费次数 | 0 | 1 |
| 有没有建出订单 | 有 | 没有 |
| Redis 库存 | 9 | 9 |
| 用户已占用配额 | 1 | 1 |
| 回补完成标记 | 没有 | 没有 |
| 拿原始预约 ID 去查 pending | 查不到 | 查不到 |

你说巧不巧，两边的 Redis 状态看起来一模一样。

可 A 的库存本来就应该占着，B 的库存应该已经退回去了。

尤其是 B，数据库预约已经失败了，订单也没建出来，库存还占着，配额也还占着。

按预约 ID 去查，pending 倒是没了。

它是什么时候没的？

## 先不回补，光预扣行不行？

这里有两个假设。

- 假设 1，预扣写进去了，回补的时候把 pending 删了，但是没把库存加回去。
- 假设 2，预扣的时候写进去的就已经是另一个东西了。

怎么区分？

把观察点挪到消息发布之前。只看预扣刚结束的时候，拿什么 ID 来查，能查到什么。

当时的读回记录换成 Redis 命令来表示，大概是这样。

```text
ZSCORE pending 7581980508649684995    → nil
ZSCORE pending 7581980508649684996    → nil
ZRANGE pending 0 -1                   → 7.5819805086497e+18
```

这里用 `pending` 代指实际的 Redis Key `seckill:reservation:pending:zset`。

这时候两笔预约在 MySQL 里都是 `RESERVED`，Outbox 都是 `PENDING`，消费者还没收到消息。

所以开头那条断言到底验证了啥？

它验证了集合里没有 `"7581980508649684995"` 这个字符串。

至于这个字符串之前来过没有，它没问。

正好，回补 Lua 也拿着原始 ID 对应的字符串去查。

## 为啥 MySQL、Outbox，甚至 Redis 的 key 都是对的？

我这边预约 ID 是 `RedisIdWorker.nextId` 生成的，Java 侧拿到一个 `Long`。

假如 ID 生成器撞了，那在 Java 这里就应该拿到两个一样的 ID。

但现在连 Redis 里两个 Hash 的 key 都能区分开，怎么进了 Hash 就区分不开了？

顺着这一个 ID 往下追，先看 Redis 预扣。

下面的代码只保留和 ID 有关的部分，变量名做了简化。

```java
String id = reservationId.toString();
String reservationKey = "seckill:reservation:" + id;
```

实际的 key 由 `VoucherKeyBuilder` 拼好。

Lua 拿到这个 key 的时候，后面那串数字已经在上面了。

同一串数字还会作为参数传给 Lua。

R06 的旧版预扣脚本 `seckillVoucherQuality.lua` 第 35–37 行做了这么一件事。

```lua
local reservationId = tonumber(ARGV[1])
local userId        = tonumber(ARGV[2])
local voucherId     = tonumber(ARGV[3])
```

然后第 127 行起写 Hash，第 140 行写 pending，展开看大概是这样。

```lua
redis.call('HSET', reservationKey,
    'reservationId', reservationId,
    'userId', userId,
    'voucherId', voucherId)

redis.call('ZADD', pendingKey, nowMs, tostring(reservationId))
```

破案了。

同一条 `HSET` 命令，key 是 Java 拼好的，value 是 Lua 转过的。

你拿着完全正确的 key，可以精准地查到一份写错了自己 ID 的快照。

那 MySQL 为啥没受影响？

`VoucherServiceImpl` 先调 Redis 做预扣，成功以后再调 `SeckillReservationOutboxPersistenceService.persist`，在同一个 MySQL 事务里写预约和 Outbox。

这里写预约主键、写 Outbox 的 `aggregate_id`，用的都是 Java 手里那个 ID。

中间没有一步跑去 Redis 里 `HGET` 一下，问问 Lua 刚刚把我存成几号了。

所以一路查 MySQL 预约、Outbox、RabbitMQ 建单消息里的业务 ID，全对。

再回头看 Redis，连 key 都对。

漏查一个 Hash 字段，再少做一次 `ZRANGE`，这个 bug 就很容易漏过去。

## `tonumber` 完了再 `tostring`，不就转回来了吗？

拿上面两个 ID，直接用 Java 试一下。

这里用 `double` 模拟这版 Redis Lua 里 `number` 的精度。

```java
long a = 7581980508649684995L;
long b = 7581980508649684996L;

System.out.println(a == b);                   // false
System.out.println((double) a == (double) b); // true
System.out.println((long) (double) a);        // 7581980508649684992
System.out.println((long) (double) b);        // 7581980508649684992
System.out.println(Math.ulp((double) a));      // 1024.0
```

最后一行是啥意思？

平时说 `double` 有 53 位二进制有效精度，整数到 2 的 53 次方都能精确表示。

再往上就得跳着表示了。

跳多远呢？

在这两个 ID 附近，两个相邻的 `double` 差了 1024。

A 离 `…4992` 差 3，B 离它差 4。

转完都落在了 `…4992` 上。

到这里还没调 `tostring` 呢。

现在只给你一个 `7581980508649684992`，让你写个函数判断它原来是 A 还是 B。

怎么写？

### 怎么又冒出来一个 5000？

再看一个容易把人绕晕的地方。

上面 Java 明明打出来的是 `…4992`，为啥 Hash 里面是 `…5000`，ZSet 里又是另外一串？

把这几行放在一起看。

```text
double 实际表示的整数       7581980508649684992
样本里 HSET 写入的文本      7581980508649685000
样本里 tostring 的结果      7.5819805086497e+18
把上一行按十进制展开         7581980508649700000
```

前两行的区别在于怎么把浮点数写成文本。

`HSET` 这边直接把 Lua 数值交给了 `redis.call`，`ZADD` 这边自己先调了一遍 `tostring`。

我这次用的是 Redis 7.2.13。

翻了一下它的 [script_lua.c](https://github.com/redis/redis/blob/7.2.13/src/script_lua.c#L756-L773)，Redis 对传给 `redis.call` 的数值参数有专门的文本转换逻辑。

而 [Lua 5.1 默认的数字文本格式](https://www.lua.org/source/5.1/luaconf.h.html) 是 `%.14g`。

这里 `tostring` 又少保留了几位有效数字。

再用 Java 试两行。

```java
System.out.println(
    (double) a == Double.parseDouble("7581980508649685000")
); // true

System.out.println(
    (double) a == Double.parseDouble("7.5819805086497e+18")
); // false
```

好家伙。

第一次丢精度，发生在整数转浮点数的时候。A 和 B 已经分不开了。

第二次丢精度，发生在 Lua 把这个浮点数格式化为字符串的时候。

这次连刚才那个浮点数本身都还原不回来了。

所以拿到 ZSet 里那串字符，想用 `BigDecimal` 把科学计数法展开，能救回来吗？

```java
System.out.println(
    new BigDecimal("7.5819805086497e+18").toPlainString()
);

// 7581980508649700000
```

现在确实是一个规规矩矩的十进制整数了。

它是 A 吗？

是 B 吗？

### 那为什么最后只有一条？

`ZADD` 用 member 区分成员。

A 进来，登记一条 `"7.5819805086497e+18"`。

B 进来，Redis 一看，这个 member 我有啊，更新一下 score。

这里 score 存的是毫秒时间。

假设两次登记时间分别是 t1 和 t2，过程大致如下。

```text
预扣 A

7.5819805086497e+18    t1

预扣 B

7.5819805086497e+18    t2
```

哪怕两次时间不一样，最后也只能看到后一次登记的分值。

你没法对着这个时间戳问 Redis，刚才这样的预约一共来了几笔。

## 那消费者怎么还能 ACK？

再回来看失败的那笔预约 B。

建单消息连续消费失败，经过 RabbitMQ 的死信路由进入 DLQ。

DLQ 消费者会拿着 `messageId` 回查持久化的建单 Outbox，核对聚合类型、事件类型和版本，再从中取得预约 ID，交给失败处理服务。

光凭一个消息 Header 不能决定给谁加库存。

这些都对上了，拿到的当然还是精确的预约 ID。

接下来有个事务边界。

我这边会先把预约从 `RESERVED` 条件更新为 `FAILED`，等数据库事务提交，再通过 `afterCommit` 执行 Redis 回补。

所以数据库里能看到 `FAILED` 的时候，Redis 回补可能还没开始。

然后进入 `rollbackSeckillReservationHold.lua`。

里面有这么个判断，简化一下。

```lua
local reservationId = tostring(ARGV[1])

local pending = redis.call(
    'ZSCORE',
    pendingKey,
    reservationId
)

if ARGV[4] == '1' and not pending then
    return 0
end
```

这里的 `ARGV[4]` 是一个叫 `requirePending` 的开关。

为啥还要有个开关？

因为不同阶段的回补，前提不一样。

| 回补场景 | 是否要求 pending 存在 |
| --- | --- |
| 建单失败收口 | 是 |
| DLQ 建单失败回补 | 是 |
| 后台对账处理失败预约 | 是 |
| 已建单后的订单超时关闭 | 否 |

正常建单成功之后，建单阶段的 pending 就会被移除。

要是订单超时关闭的时候还要求它存在，那正常订单也别想退库存了。

现在回到 B。

DLQ 走的是受限回补，`requirePending` 为 `1`。

查一下 `"7581980508649684996"`。

查不到。

按这个分支，返回 0。

后面加库存、退配额的代码压根没走到。

那 Java 这边怎么处理这个 0 呢？

`SeckillReservationFailureService` 里有这么一段，省略部分入参和异常信息。

```java
voucherUtils.afterCommit(() -> {
    Long result = redisRepair.rollbackPendingHold(...);

    if (result == null || (result != 0L && result != 1L)) {
        throw new UnresolvableSeckillDeadLetterException(...);
    }
});
```

| Lua 返回值 | Java 怎么处理 |
| --- | --- |
| 1 | 接受，本次完成回补 |
| 0 | 接受，可能已经回补过，也可能不满足本次回补条件 |
| -2 | 预约身份不一致，进入异常处理 |
| null | 进入异常处理 |

把这几步串起来看。

```text
DLQ Listener 收到消息
        ↓
依据 messageId 回查 Outbox
        ↓
MySQL 将预约更新为 FAILED
        ↓
数据库事务提交
        ↓
afterCommit 执行 Redis 回补
        ↓
精确 pending 查不到
        ↓
Lua 返回 0
        ↓
Java 接受这个 0
        ↓
Listener 正常返回
        ↓
容器可以 ACK
```

所以这次挺巧的。

回补代码跟开头那个测试，查的是同一个 key、同一个 member，拿到了同一个 `nil`。

- 回补代码看了一眼，没这笔，算了。
- 测试里那条 pending 断言看了一眼，没这笔，过了。

俩都挺满意。

库存还是 9。

幸好后面还有一条库存断言。

## 修法

R08 改的是写入这头。

三个 ID 都保留原始十进制字符串。

```lua
local function decimalId(value)
    if value and string.match(value, '^[1-9]%d*$') and
            (#value < 19 or
            (#value == 19 and value <= '9223372036854775807')) then
        return value
    end
end

local reservationId = decimalId(ARGV[1])
local userId = decimalId(ARGV[2])
local voucherId = decimalId(ARGV[3])
```

任意一个校验不过，脚本直接返回参数错误，不往下写。

校验通过之后，写 Hash 和 pending 的时候直接使用这些字符串。

```lua
redis.call('HSET', reservationKey,
    'reservationId', reservationId,
    'userId', userId,
    'voucherId', voucherId)

redis.call('ZADD', pendingKey, nowMs, reservationId)
```

为什么连 `userId`、`voucherId` 一起改？

因为它俩在前面也各过了一遍 `tonumber`。

就算这次造出来的用户 ID 足够小，没丢精度，难道我要靠用户 ID 永远足够小来保证这个脚本写对吗？

库存要减，配额要比较，时间要排序。

预约 ID 在这段代码里要干啥？

原样存进去，等另一个人拿着同一串字符来查。

那我转它干嘛？

### 不转成数字，怎么判断它有没有超过 Long.MAX_VALUE？

还挺简单的。

我这里的业务 ID 要求是正整数，先用正则限制成规范的十进制字符串。

```lua
string.match(value, '^[1-9]%d*$')
```

然后看长度。

- 小于 19 位，肯定没超过 `Long.MAX_VALUE`。
- 大于 19 位，肯定超过了。
- 等于 19 位，跟 `"9223372036854775807"` 按字符串比较就行。

两个长度相同、只由 ASCII 数字组成的正十进制字符串，直接从高位往低位比，大小关系就能确定下来。

> 较真一点说，Lua 5.1 的字符串比较底层走的是 `strcoll`，Redis 启动时又执行了 `setlocale(LC_COLLATE, "")`。不过等长的纯 ASCII 数字串在常见 locale 下和逐字节比较的结果一致，这里不受影响。

当然，如果我为了判断这个 ID 有没有超过 `Long.MAX_VALUE`，又顺手写了一次 `tonumber`……

那这篇博客就可以从头再读一遍了。

### 测试怎么改？

开头那条断言可以留着。

要补的是它前面那半截。

实际回归里，我增加了相邻长整型 ID 的预扣验证。后续又在 R13 里覆盖了下面这些边界。

```java
long[] ids = {
    1,
    (1L << 53) - 1,
    1L << 53,
    (1L << 53) + 1,
    Long.MAX_VALUE - 1,
    Long.MAX_VALUE
};
```

除了检查 Hash 里的三个 ID，还要读取 pending 的完整成员集合，再走真实的 Broker 和消费逻辑。

如果单独给这个 bug 写一个方便说明问题的回归测试，我会挑开头那两个只差 1 的 ID，放到一个独立、初始为空的 pending 集合里。

让两笔都能合法预扣，先不启动消费者。

伪代码大概是这样。

```java
reserve(a);
reserve(b);

assertThat(allPendingMembers())
        .containsExactlyInAnyOrder(a, b);

assertThat(reservationIdInHash(a)).isEqualTo(a);
assertThat(reservationIdInHash(b)).isEqualTo(b);

failAndRollback(a);

assertThat(allPendingMembers())
        .containsExactly(b);

failAndRollback(a);

assertThat(allPendingMembers())
        .containsExactly(b);
```

这里的 `a`、`b` 都是原始十进制字符串。

`allPendingMembers()` 直接读完整的原始 member，别先转 `Long`，也别把解析失败的过滤掉。

为啥费劲造两笔？

只造一笔也能抓到精度丢失。

造两笔还能问一句，**你把 A 退了，B 还在吗？**

再把库存和配额也带上。

这里换一组测试条件，假设 A、B 是两个不同的用户，抢同一张券，共享一份初始库存 10。

| 操作 | pending 全集 | 库存 | A 用户已占配额 | B 用户已占配额 |
| --- | --- | ---: | ---: | ---: |
| 预扣 A、B | A、B | 8 | 1 | 1 |
| 回补 A | B | 9 | 0 | 1 |
| 再回补一次 A | B | 9 | 0 | 1 |

第一次回补还要查 A 的完成标记。

再把 Hash 里的用户、券 ID 和输入逐个比一下。

这样预扣写错、回补没做、误删了 B、重复退库存，分别有地方能红。

到这里，要是 Redis 是空的，这篇博客差不多就可以结束了。

## 旧的 pending 怎么办？

R08 修了新写入。

发个版，Redis 里那条 `"7.5819805086497e+18"` 还在。

我这边恰好还有个后台对账任务 `SeckillRedisReconcileTask`。

它会扫 pending，把 member 读成 `Long`，再去查数据库。

那它读到这串东西会怎么样？

```java
Long.valueOf("7.5819805086497e+18");

// NumberFormatException
```

R08 当时的处理是，解析失败，直接把这个原始 member 移除。

```java
try {
    reservationId = Long.valueOf(reservationIdText);
} catch (NumberFormatException e) {
    stringRedisTemplate.opsForZSet().remove(
            SECKILL_RESERVATION_PENDING_ZSET_KEY,
            reservationIdText
    );
    return;
}
```

即使能解析，查不到数据库预约，快照又缺字段，也有分支会把精确 member 删掉。

后面做 R13 的时候，我专门拿 R08 版本的对账任务测了一下。

单独放进去一条科学计数法的 member，score 为 17。

对账扫完，再跑一遍 `ZRANGE`。

这回集合真的空了。

库存呢？

解析都没过，连要回补的是谁都不知道。

原本还能拿着这个奇怪的 member 和它的 score 去查点东西。

现在连这个也没了。

### 更巧的是，那个错的 ID，后来还真给我造出来了

看到这里可能有人会说，你不是还有 Hash 吗？里面不是还有个数字吗？

好。

我又造了一笔新预约。

它的真实 ID 就叫：

```text
7581980508649685000
```

对，就是前面 A 和 B 被舍入之后，写进 Hash 里的那个数字。

这次叫它 C。

```text
旧预约 A 的真实 ID     7581980508649684995
旧预约 B 的真实 ID     7581980508649684996

旧 Hash 里存的错误 ID  7581980508649685000

新预约 C 的真实 ID     7581980508649685000
```

现在你拿着旧 Hash 里面那个数字去查数据库。

恭喜你，查到了。

然后呢？

查到的是谁？

这个场景后来真的让我加进 R13 的回归测试里了。

为了控制 ID 的输入边界，测试里指定了预约 ID，旧预约走旧版预扣 Lua，新预约走修复后的预扣 Lua。建单、消息投递、死信处理、数据库和 Redis 都走实际的测试环境。

实际夹具里还放了其他几笔成功和失败的预约，这里只拎出和这个问题有关的几笔来说。

我让 C 也走一次建单失败，又故意把它的配额临时改成非法值，让这笔预约在 DLQ 处理时暂时无法回补，留给后面的对账任务。

为什么还要多折腾这一步？

我要让对账任务在同一轮扫描里，同时碰到那条旧的异常 member 和 C 的合法 member。

等 DLQ 处理结束，我撤销刚才注入的配额故障，把配额恢复为原来的 1。

这时候去看 pending。

```text
7.5819805086497e+18
7581980508649685000
```

再看看 C。

```text
MySQL 预约状态     FAILED
订单数量           0
Redis 库存         9
已占用配额         1
回补完成标记       无
```

然后让修复后的对账任务跑两次。

| 观察项 | 对账前 | 第一次对账后 | 第二次对账后 |
| --- | --- | --- | --- |
| C 的库存 | 9 | 10 | 10 |
| C 的已占配额 | 1 | 0 | 0 |
| C 的精确 pending | 存在 | 不存在 | 不存在 |
| C 的回补完成标记 | 无 | 有 | 有 |
| 旧异常 member | 存在 | 存在 | 存在 |
| 旧异常 member 的 score | 原值 | 不变 | 不变 |

最后再查一次 pending。

```text
7.5819805086497e+18
```

又剩一条了。

不过这次是我希望看到的结果。

C 的库存退了，配额退了，重复执行也没有再加一次库存。原来那条无法确认归属的 member 和它的分值都还在。

这次实验里让我觉得最有意思的地方是，旧数据里那个错误的 ID，长得非常合法。

能转 `Long`，没有越界，数据库里甚至真有对应的预约。

你写个存在性校验，它还能给你过了。

顺手再算一下，C 的 `…5000` 转成 `double`，落点也是 `…4992`。

要是 C 当初也走的旧脚本，它会成为第三个挤进那条 member 里的预约。

### MySQL 里有两笔，照着补两笔不就行了？

先得知道每一笔到底还欠不欠一次回补。

数据库里的 `FAILED` 说的是预约失败了。

想确认有没有建出订单，还要顺着 `reservation.order_id` 去查，再核对订单业务类型、`biz_id` 和用户归属。

几边对不上就得把冲突留下来。

好，假设这些我都查完了。

两笔确实都失败了，都没订单。

能加库存了吗？

举个算账的例子。

下面是为了说明问题假设的两段历史，跟前面隔离测试的实测数据分开看。

假设同一个用户有两笔同一张券的失败预约，仍然叫 A 和 B。

现在只能查到两次预扣、一次返还，返还记录上偏偏没写预约 ID。

快照和完成标记也都过期了。

| 历史 | A | B | 还占几份库存 | 用户已占配额 |
| --- | --- | --- | ---: | ---: |
| caseA | 退过了 | 没退 | 1 | 1 |
| caseB | 没退 | 退过了 | 1 | 1 |

现在失败消息 A 又投了一次。

caseA 要跳过，caseB 要回补。

你能查到的库存、配额、预约状态和订单结果，全一样。

再给你一条 A、B 都能写出来的旧 member，能选出来吗？

而且我这里还白送了一个条件，明确告诉你一共退过一次。

实际那条旧 member 连一共预扣过几次都没记。

### 不是还有 Hash 和回补完成标记吗？

有。

这俩都值得查。

Hash 的 key 是精确的，没过期就能按原 ID 找回来。

但里面三个 ID 得各自核一遍，成功处理流程也可能改写状态等字段。

能找到这张快照，和这笔库存今天还占着，是两回事。

我原来的回补机制里，还给每笔预约单独做了回补完成标记，用精确 ID 拼 key。

```text
seckill:reservation:rollback:<reservationId>
```

TTL 是 `604800000 ms`，也就是 7 天。

标记还在，或者原快照里有可信的 `rollback_done`，都能帮忙判断这笔已经处理过。

反过来呢？

我今天成功退了一笔库存，过了 8 天你来查，发现没有 marker。

然后你就打算再给我退一笔了？

### 那 R01 为什么专门测过 Hash 过期也能回补？

R01 是前面做库存回补幂等性整改的那一轮。

这条测试确实过了。

它的前半段特别重要。

1. 在隔离 Redis 里构造一笔已知只预扣过一次、尚未回补的持有状态。
2. 主动删除预约 Hash，模拟它已经自然过期，保留精确 pending。
3. 调用真实回补 Lua，验证首次回补成功，重复执行不会再增加库存。

测试里的代码大致是这样。

```java
redis.template.opsForValue().set(stockKey, "9");
redis.template.opsForValue().set(quotaKey, "1");

redis.template.opsForHash().putAll(reservationKey, Map.of(
        "reservationId", "7",
        "status", "RESERVED",
        "stock_held", "1",
        "user_acquired_held", "1"
));

redis.template.opsForZSet().add(pendingKey, "7", 1);
```

然后把 Hash 删掉。

```java
redis.template.delete(reservationKey);

assertThat(release()).isEqualTo(1L);
assertThat(release()).isZero();

assertReleased();
```

这里没有坐在电脑前等 Hash 自己过期，直接构造了它过期之后的状态。

第一步是测试自己做的。

所以第三步执行的时候，我知道这笔 pending 是怎么来的，也知道这笔库存之前有没有退过。

换成一份历史快照，打开 Redis 一看，Hash 没了，pending 里躺着一个格式正确的 ID。

现在请把第一步证明一下。

这就是我最后没法直接放行存量升级的原因。

## 对账改成跳过异常 member，还得停写吗？

得。

不过先看 R13 改完以后，对账任务大致怎么处理。

| 扫到什么 | 怎么办 |
| --- | --- |
| `7.5819805086497e+18`，解析失败 | 保留原文和 score，跳过 |
| `+123`、`00123`，能转成 `Long`，但不是规范的正十进制 ID | 同样保留，跳过 |
| 格式正确，查不到数据库预约 | 同样保留，跳过 |
| 精确 ID，能关联到 `FAILED` 或 `CLOSED` 的预约 | 继续调原来的受限回补 Lua |

第二行很容易漏。

```java
Long.valueOf("00123"); // 123
Long.valueOf("+123");  // 123
Long.valueOf("123");   // 123
```

可在 ZSet 里，你删一个 `"123"` 试试，`"00123"` 还好好地待在那儿。

所以这里还要检查一下，转成 `Long` 之后再转回来，和原始 member 是不是同一个字符串。

```java
if (reservationId <= 0
        || !reservationId.toString().equals(reservationIdText)) {
    return;
}
```

第三行也挺纠结。

前面说过，先 Redis 预扣，再 MySQL 提交。

刚好扫在这两步中间，当然查不到预约。

等事务提交完，下次扫还能接着处理。

要是事务失败了，应用会尝试补偿。

但万一进程中断了，或者补偿也失败了，就真有可能只剩一笔 Redis 预扣。

现在后台也不会自动释放这种无法确认归属的孤立持有了。

代价是这份库存可能一直占着，得把证据留下来另行核定。

当时还留下了另一个问题。

异常记录一直占着扫描结果的第一页，后面的合法预约怎么办？

这个问题后来在 R11 单独处理了，默认批次容量仍然是 200。最终版本还增加了 Hash 身份冲突检查，执行前重新核对 pending 和到期资格等保护。

这个坑也挺有意思，留到下一篇讲。

### 那为啥还要停写？

看最后一行。

假设迁移脚本很热心，从 MySQL 里捞出 A 和 B，把那条科学计数法的 member 删掉，往 pending 里补上两个精确 ID。

这下格式校验能过了，数据库能查到了，状态也是 `FAILED`。

对账任务终于可以正常工作了。

原来的回补 Lua 会查精确 pending、完成标记，Hash 还在的话也会核对预约 ID 和完成状态，再验证配额。

可如果 Hash 和 marker 恰好都过期了，配额又还有一份呢？

回到上面的 caseA。

| 预约 | 真实情况 |
| --- | --- |
| A | 已经回补过 |
| B | 还没有回补 |

现在占着配额的是 B。

我亲手给已经退过的 A 补了一条精确 pending，A 先被扫到，就有可能拿着 B 的那一份配额把库存又退了。

再翻一下回补 Lua。

```lua
local stockHeld = '1'
local userAcquiredHeld = '1'

if reservationExists then
    -- 省略身份和完成状态检查

    stockHeld = tostring(
        redis.call('HGET', reservationKey, 'stock_held') or '0'
    )

    userAcquiredHeld = tostring(
        redis.call('HGET', reservationKey, 'user_acquired_held') or '0'
    )
end
```

注意这两个变量的默认值。

当整个 Hash 已经不存在的时候，下面这个 `if` 根本不会进去。

两个变量还是 `'1'`。

再往下看。

```lua
local decrementQuota =
    userAcquiredHeld == '1'
    and hasPositiveQuota(redis.call('GET', userAcquiredKey))

if stockHeld == '1' then
    redis.call('INCR', stockKey)
end

if decrementQuota then
    redis.call('DECR', userAcquiredKey)
end
```

配额是否为正，控制的是配额要不要减一。

库存要不要加一，看的是 `stockHeld`。

所以还有一个更麻烦的问题。

假设刚才 A 已经错误地回补了一次，配额现在变成 0 了。

轮到 B 的时候，B 的 Hash 也没了，完成标记也没有，精确 pending 却被我补上了。

其他条件都满足，配额为 0，库存还能加吗？

能。

把这个假设继续算下去。

假设初始库存是 10，A 和 B 各预扣一份，A 曾经正常回补过一次。

| 操作 | 库存 | 用户已占配额 |
| --- | ---: | ---: |
| 预扣 A、B | 8 | 2 |
| A 正常回补 | 9 | 1 |
| 历史证据过期，迁移脚本补造 A、B 的 pending | 9 | 1 |
| A 再次被回补 | 10 | 0 |
| B 被回补 | 11 | 0 |

这张表是根据脚本执行条件推演的假设场景，不是实际历史库存读数。

现在库存 11，配额 0。

你要是只检查用户配额，甚至还挺正常的（笑）。

**迁移脚本补上的这条记录，恰好是回补脚本用来判断能不能动库存的依据。**

停写也是为了这个。旧版本还在写，新的碰撞 member 就会继续产生；新版本的对账和回补一上线，又可能对还没核验的数据动手。得先冻住，拿到一份不再变化的快照，才谈得上核查。

最后我决定，遇到历史库存归属歧义，整批阻断存量升级。

先停掉旧版本相关写入，保留可追溯的数据快照。在启动新版本的消费者、对账任务及其他写入端之前，对整批存量做只读核查。

能追到逐笔预扣、建单和回补历史的，按证据核定。

归属冲突、无法确认有没有退过的，保留原始线索，另行核查。

整批达不到放行条件，就阻断这次带存量的直接升级。

这里还有一个限制。

目前应用本身没有自动强制执行这套存量升级准入流程。要是有人绕过检查，直接拿着一份未经核验的历史数据库和 Redis 启动应用，现有的对账及回补入口仍然可能被触发。

所以我最终冻结下来的 Baseline V2，支持范围限定为：

```text
CLEAN INITIALIZATION ONLY
```

全新初始化 MySQL、Redis 和 RabbitMQ，不继承未经核验的历史业务数据、库存、配额、pending 和历史消息。

历史存量升级以后要做，再单独验收。

我当前的目标是建立一套可信、可重复初始化的交易系统和 Agent Runtime 基线，后面还要拿它做 Agent Eval。

暂时没有打算为了这个问题，再给自己造一个完整的历史数据治理平台（笑）。

## 补个后续，Redis 扣了库存，MySQL 还没来得及写，进程真挂了怎么办？

前面提到这个窗口的时候，我是顺着源码看到的。

后来做 R11 和最终工程验收的时候，还真让我测出来了。

在最终验收的 FA05 实验里，我在全新隔离环境中，通过真实的普通用户注册入口建立测试用户，准备合法的券模板，再通过实际 HTTP 业务入口发起秒杀预扣。

然后在 Redis 预扣完成、MySQL 第一次预约写入之前，直接终止测试进程。

HTTP 客户端那边观察到连接断开。

再去独立查 MySQL 和 Redis。

| 观察项 | 进程中断后 | 四个多小时后 |
| --- | --- | --- |
| Redis 库存 | 9 | 9 |
| 用户已占配额 | 1 | 1 |
| pending | 存在 | 存在 |
| 预约 Hash | 存在 | 已过期 |
| 回补完成标记 | 没有 | 没有 |
| MySQL 库存 | 10 | 10 |
| MySQL 预约 | 0 条 | 0 条 |
| 建单 Outbox | 0 条 | 0 条 |
| 订单 | 0 条 | 0 条 |

这次我还赶在 Hash 过期之前留下了原始快照，两个持有标志都是 1。

第一次后台告警是在进程中断大约 31 秒之后。

然后把证据交给只读诊断脚本。

```text
INDETERMINATE
BLOCKED
automatic_write = false
```

四个多小时以后，Hash 已经没了。

库存还是 9，配额还是 1，pending 那条记录和它原来的 score 都还在。

这笔孤立持有最终登记的状态也很老实。

```text
OPEN / HELD
```

它还占着库存。

目前预约 Hash 的生命周期大约是 15 分钟，后台告警又有限频和抽样机制。这次实验赶得及留下证据，不代表每一笔异常都能赶得及。

人工核查要多久，也没有经过验证。

这些限制最后都保留在了冻结记录里。

至于为什么我明明亲手制造了这次进程中断，知道它是怎么来的，最后还要让系统给我返回一个 `INDETERMINATE`……

这个我也想单独写一篇。

## 关于这次实验的证据范围

最后交代一下版本。

这次 R13 从 R08 的提交往回查。

```text
R08
bd8cf5839c8009e32fbfb6ec4d769ba8b0e3f726

R06，也就是 R08 的直接父提交
7cff30d02e3aa7c230778f596a585ec769c1bb85
```

旧版预扣脚本取自 R06，R08 修复新预约的 ID 写入，R13 继续处理历史身份碰撞、证据保护和升级限制。

两个不同的预约 ID 撞成一个 member，是隔离环境实测到的。

旧 Hash 里的错误 ID 恰好对应另一笔合法新预约，也是专门构造并实际跑过回归的。

Redis 已扣、MySQL 还没写入就发生进程中断的窗口，后续也通过独立进程实验验证了。

前面 caseA、caseB 和人为补造 pending 之后库存可能变成 11 的例子，是为了说明信息不足时的业务风险推演。

至于真实历史生产环境到底有没有、还有多少这样的预约，没有拿到授权的历史生产快照。

结论仍然是 `UNVERIFIED`。

## 收束

回头看，开头那条断言跟最后那个升级决定，问的其实是同一个问题。

测试跑完，我指着 `ZSCORE` 返回的 `nil` 说，B 已经退了。

那你先让我看看，退之前 B 在不在？

准备升级，我指着 pending 里的 B 说，B 还没退。

那你先让我看看，这条 B 是当初预扣写进去的，还是刚才迁移脚本补进去的？

写测试的时候，把断言往前挪几行就能看见。

查历史数据的时候，能回答这个问题的那份记录，可能已经过期了。