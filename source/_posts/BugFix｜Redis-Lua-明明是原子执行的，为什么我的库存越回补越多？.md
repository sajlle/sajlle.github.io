---
title: BugFix｜Redis Lua 明明是原子执行的，为什么我的库存越回补越多？
date: 2026-12-20 14:08:10
categories:
  - [BugFix]
  - [技术手记]
tags:
  - Redis
  - Lua
  - 幂等
  - 集成测试
---

## TL;DR

- 同一笔秒杀预约，回补两次，两次都报错，库存从 9 变成了 10，又变成了 11。这个完整过程是在隔离的 Redis 8.10.2 上测到的。
- 旧脚本先 `INCR` 库存，再读用户配额。这次配额转不成数字，Lua 拿 `nil` 跟 0 比大小，报错退出。前面加的库存留了下来，后面那句「这笔已经退过了」没来得及写。
- 最后我还是先 `INCR`，再 `DECR`。改的是执行 `INCR` 之前，我得先知道后面那个 `DECR` 到底能不能做。

## 上一篇有句话，我写得还挺轻松的

上一篇讲两个预约 ID 怎么在 Redis 里撞成了同一个。写到后来，我又造了笔新预约，管它叫 C。

中间有这么一句。

> 我让 C 也走一次建单失败，又故意把它的配额临时改成非法值，让这笔预约在 DLQ 处理时暂时无法回补，留给后面的对账任务。

这段当时一行就写过去了。

现在把它拎出来看一下。

我想让库存暂时别加回来。

于是我把用户配额改坏了。

哎？

**我改的是配额，我凭啥觉得库存就不会动了？**

这个我还真测过。

上篇那笔 C 做实验的时候，回补脚本已经改好了。今天往前倒一倒，看一下改之前的版本。

上篇结尾那个 200 条的坑，这篇先不填，让更早的 R01 插个队。

这回不用上篇那两个差 1 的 19 位 ID 了。为了测这一个问题，集成测试里的预约 ID 就叫这么个数。

```text
7
```

我把预扣成功、还在等建单的预约 ID 放在一个 ZSet 里，叫 pending。建单失败走回补入口，会先拿着预约 ID 去 pending 里找。

上篇拿着原始 ID 去查，查不到。

这回 7 在里面待得好好的。

然后库存断言又挂了。

```text
[stock after rejection 1]
expected: "9"
 but was: "10"
```

哎，等一下。

上一篇费半天劲，想让这个 9 变成 10。

现在好不容易给你加到 10 了，怎么又不乐意了？

## 因为我刚刚断言过，这次回补得失败

我这边秒杀是先在 Redis 里扣掉一份库存，给这个用户记一份已占用的配额，再异步建单。

假设这张券一共 10 份，用户抢了一份。建单最后失败了，我要把这一份退回去。

| 什么时候 | 剩余库存 | 这个用户已占用的配额 |
|---|---:|---:|
| 抢之前 | 10 | 0 |
| 预扣成功 | 9 | 1 |
| 建单失败，回补完成 | 10 | 0 |

这里的配额记的是**已经占了几份**，所以退的时候要减一。

给这条链路补集成测试的时候，我在隔离 Redis 里准备了一笔预扣快照。预约 ID 是 `7`，库存是 `9`，配额是 `1`，`stock_held` 和 `user_acquired_held` 都是 `1`，表示这份库存和配额还占着。pending 里也有它。

然后我就改了一个地方。

```java
redis.template.opsForValue().set(keys.get(2), "invalid");
```

`keys.get(2)` 就是这个用户在这张券上的配额 key。

我想看一下，万一配额坏了，等我把这个数据修好，原来的预约还能不能接着退。

测试里的 `release()` 会调项目实际的回补 Lua。下面是 `SeckillPendingHoldRollbackIT` 里的几行，先把循环拿掉。

```java
var error = assertThrows(DataAccessException.class, this::release);

assertThat(error.getMostSpecificCause())
        .isInstanceOf(RedisCommandExecutionException.class);

recordState("rejection-1");

assertThat(redis.template.opsForValue().get(keys.get(1)))
        .as("stock after rejection 1")
        .isEqualTo("9");
```

前两个断言都过了。

确实抛了异常，往下翻也确实是 Redis 执行命令时报的错。

再单独发一条 `GET` 去看库存。

10。

我顺手把旁边几个 key 也查了一遍。这是修复前在 Redis 7.2.13 上跑出来的结果。

| 查什么 | 调用前 | 报错回来以后 |
|---|---|---|
| `GET` 库存 | `9` | `10` |
| `GET` 已占用配额 | `invalid` | `invalid` |
| `ZSCORE pending 7` | `1.0` | `1.0` |
| `GET` 这笔预约的回补完成标记 | 没有 | 没有 |

这里的 `1.0` 是我给测试数据填的 score。实际预扣写的是毫秒时间戳。

我就想问问这笔预约。

你到底退过没有？

看库存，退了。

看回补完成标记，没记。

再看 pending，还在那儿排着队等我退。

## 第 66 行和第 71 行

翻一下当时的 `rollbackSeckillReservationHold.lua`。

名字还挺应景的（笑）。

旧版第 65 到 74 行原样贴出来。

```lua
if stockHeld == '1' then
    redis.call('INCR', stockKey)
end

if userAcquiredHeld == '1' then
    local current = tonumber(redis.call('GET', userAcquiredKey) or '0')
    if current > 0 then
        redis.call('DECR', userAcquiredKey)
    end
end
```

第 66 行，`stockHeld` 是 `'1'`，加库存。

第 70 行，取配额。

这里我还挺贴心，怕这个 key 不存在，给它加了个 `or '0'`。

拿刚才那笔数据代进去看看。

```lua
local current = tonumber('invalid' or '0')
```

`'invalid'` 在 Lua 里是真值，`or` 后面那个 `'0'` 根本用不上。

再算一步。

```lua
local current = tonumber('invalid')  -- nil
```

然后第 71 行。

```lua
if current > 0 then
```

拿 `nil` 跟 0 比大小。

预验收那次，Redis 把行号都给我指出来了。

```text
ERR user_script:71: attempt to compare number with nil
```

那我标记回补完成的代码写在哪儿？

紧挨着，在它下面。

```lua
if reservationExists then
    redis.call('HSET', reservationKey,
        'status', finalStatus,
        'failReason', failReason,
        'stock_held', '0',
        'user_acquired_held', '0',
        'rollback_done', '1'
    )
end
redis.call('SET', rollbackMarkerKey, '1', 'PX', markerTtlMs)
redis.call('ZREM', reservationPendingZsetKey, reservationId)
redis.call('DEL', requestIdKey)

return 1
```

得先从第 71 行活着出来，才能执行到这里。

## 那 Redis Lua 的原子性呢？

顺便交代一下版本。项目正式回归用的是 Redis 7.2.13，最早那次预验收和这篇里另外做的几个小实验用的是 Redis 8.10.2。

旧脚本报错回来，库存已经从 9 加到了 10，这个现象两个版本上都看到了。后面那几个特殊的字符串能不能转成数字，咱们跟着各自的实验看。

为了写这篇，我把预约、用户配额、消息队列这些东西全拿掉，单独起了一个空的 Redis 8.10.2，跑了下面几行。

```text
> SET demo:stock 9
OK

> EVAL "redis.call('INCR', KEYS[1]); error('oops', 0)" 1 demo:stock
ERR oops script: bec01d4b02a42449aeffc5cdf53f1eb427024236, on @user_script:1.

> GET demo:stock
10
```

就两句。加一，然后故意报错。

看一下 [Redis 对 Lua 原子执行的说明](https://redis.io/docs/latest/develop/programmability/eval-intro/)。假如有个别的请求也要来买这张券，它能不能刚好插进我加库存和退配额的两行代码中间？

不能。

现在换个问法。

我自己在第二句把自己弄挂了。等我执行结束，刚才那个买券的请求终于可以进来了。

**它能看到几份库存？**

10。

这次连第二个客户端都不用开。等 `EVAL` 把错误返回给我，我自己再发一条 `GET`，就能看见第一个命令写进去的值。

Redis 没有撤销那次成功的 `INCR`。

我给项目里的脚本起名叫 `rollbackSeckillReservationHold`，是因为我要把秒杀预扣给回滚了。

至于 rollback 自己执行到一半挂了，谁来给它 rollback？

好问题。

## 我明明做了幂等呀

我还做了好几层呢。

假设现在马上用 7 号预约重试。把旧脚本从头再读一遍，看看走到 `INCR` 之前，有没有哪一步能拦住它。

| 第二次过来要查什么 | 第一次在第 71 行报错后，按代码走一遍 |
|---|---|
| 这笔预约还在 pending 吗？ | 在，`ZREM` 还没执行 |
| 独立的回补完成标记写了吗？ | 没有，`SET` 还没执行 |
| Hash 里的预约 ID 对得上吗？ | 对得上，还是 `7` |
| Hash 里的 `rollback_done` 是 `1` 吗？ | 没有，`HSET` 还没执行 |
| `stock_held` 还是 `1` 吗？ | 是，也在那条 `HSET` 里改 |

一路走下来。

该拦的地方一个都没有拦。

倒是上次唯一改成功的那个值，库存从 9 加到了 10，怎么没人查一下呢？

假如这张券有一百个人在抢，我现在读到剩余库存有 10 份，你能告诉我其中有一份是刚才给 7 号预约加回来的吗？

`INCR` 的时候只传了个 `stockKey`。

连 7 这个字都没提。

再来看一下最早预验收那次的隔离实验。同一笔预扣，连续调两次，中间没修配额，也没重新预扣。

```text
第一次    INCR    9 → 10    第 71 行报错
第二次    INCR   10 → 11    第 71 行报错
```

这两行在最早预验收的隔离 Redis 8.10.2 里有实际记录。两次报错之后，`marker_exists` 都是 0，`pending_score` 都是 1。

顺便交代一下，为什么前面 Redis 7.2.13 的表只写了第一次。

正式回归用的测试里其实写了个循环。

```java
for (int attempt = 1; attempt <= 2; attempt++) {
    var error = assertThrows(DataAccessException.class, this::release);
    assertThat(error.getMostSpecificCause())
            .isInstanceOf(RedisCommandExecutionException.class);
    recordState("rejection-" + attempt);
    assertThat(redis.template.opsForValue().get(keys.get(1)))
            .as("stock after rejection %s", attempt)
            .isEqualTo("9");
    // 后面还要查配额和预扣快照
}
```

看见最后这个库存断言没？

跑第一轮的时候，它就很尽职地把测试给我打断了。

所以旧脚本在 7.2.13 上的第二次读数，我没有。不能从 Redis 8.10.2 的实验里把那个 11 搬过来填上。

不过要定位这个 bug，第一次就够了。

因为只要我能让它报着错把库存加上去，还把这次回补需要的所有条件原封不动地留给下一次，就已经出问题了。

## 把读配额的代码往前挪一下不就好了？

第一眼看，这还不好改吗？

先 `GET`，再 `tonumber`，转不出来就报错。反正只要报错的时候还没加库存，这条测试就能过。

为了方便看，我把两个持有标志都当成 `1`，单拎出这几行写了个小脚本。

下面是我写博客时试的一种改法，项目里最后没这么改。

```lua
local n = tonumber(redis.call('GET', KEYS[2]))
if not n then error('bad quota', 0) end
redis.call('INCR', KEYS[1])
if n > 0 then redis.call('DECR', KEYS[2]) end
return 1
```

`KEYS[1]` 是库存，`KEYS[2]` 是已占用配额。为了只看解析这一步，这里每次都给配额 key 填一个值。

还是在本机单独起的 Redis 8.10.2 上跑。每一行都先把库存设回 9，写好这行的配额，再跑一次上面的小脚本，最后用 `MGET` 把这两个值读出来。

| 填进去的配额 | `tonumber` 转得出来吗 | 脚本结果 | 库存 | 配额原文 |
|---|---|---|---:|---|
| `1` | 能 | 返回 1 | 10 | `0` |
| `invalid` | 不能 | 第 2 行报错 | 9 | `invalid` |
| `01` | 能 | 第 4 行报错 | 10 | `01` |
| `1.5` | 能 | 第 4 行报错 | 10 | `1.5` |
| `1e2` | 能 | 第 4 行报错 | 10 | `1e2` |
| `nan` | 能，得到 NaN | 返回 1 | 10 | `nan` |

哎？

`1.5` 也就算了，`01` 怎么了？

看一下第 4 行报的错，省略脚本摘要。

```text
ERR value is not an integer or out of range
```

把 `01` 代回去就知道了。

```lua
local n = tonumber('01')  -- 1
```

好，拿到 1 了。

下一步我把这个 1 传给 Redis 了吗？

```lua
redis.call('DECR', KEYS[2])
```

我传了个 key。

哈哈哈哈。

Lua 里那个叫 `n` 的局部变量已经是数字 1 了，Redis 里那个 key 对应的值还好好地存着字符串 `"01"`。

[Lua 的 `tonumber`](https://www.lua.org/manual/5.1/manual.html#pdf-tonumber) 读得懂它。[Redis 的 `DECR`](https://redis.io/docs/latest/commands/decr/) 要自己从 key 里取值做整数运算，这个写法它不收。

我在前面费了半天劲，替 Lua 检查了一遍它能不能读懂这个数。

后面真正干活的那个，没问。

更巧的是，如果回归测试里只有 `invalid` 和正常的 `1`，上面这个改法两条都能给我跑绿。

### 再看最后一行，nan 怎么还成功了？

刚才光顾着看 `01` 了。

把表里第一行和最后一行单拎出来，先把调用前后的配额都挡住。

| 测试 | 脚本返回值 | 库存 |
|---|---:|---:|
| 第一组 | 1 | 10 |
| 第二组 | 1 | 10 |

光看我拿回来的这个 1，再查一次库存。

能分出来哪笔没退配额吗？

第一组填的是 `1`，跑完剩 `0`。

第二组填的是 `nan`，跑完还是 `nan`。

我又在本机这个 Redis 8.10.2 里，单独看了一下 `tonumber("nan")` 到底给了我个啥。

```lua
local n = tonumber("nan")
```

下面几个表达式的结果是实际读出来的。

```text
type(n)       number
tostring(n)   nan
not n         false
n > 0         false
n ~= n        true
```

好家伙。

这个数连它自己都觉得跟自己不相等。

但它能过我的参数校验（笑）。

```lua
if not n then error('bad quota', 0) end
```

[Lua 里只有 `nil` 和 `false` 在条件判断里算假](https://www.lua.org/manual/5.1/manual.html#2.2)。这次拿到了一个 NaN，`not n` 是 `false`，顺利往下走，库存加一。

再看下一句。

```lua
if n > 0 then redis.call('DECR', KEYS[2]) end
```

`n > 0` 也是 `false`。

刚才 `01` 好歹还走到了 `DECR`，Redis 说这个数我减不了。

到了 `nan` 这儿，连 `DECR` 都没调。

下一行就是 `return 1`。

那要是换成项目里原来那份完整的回补 Lua 呢？

前面那个五行的小脚本里，压根就没写 pending 和回补完成标记。我想看一下，换回完整的，最后那几行到底会不会走完。

于是我在同一个隔离环境里，给修复前后两份脚本各准备了一笔预扣。库存都是 9，配额都是字符串 `"nan"`，两个持有标志都是 1，pending 里有这笔预约，还没写过完成标记。

各自调一次，再去查 Redis。

| 查什么 | 修复前 | 修复后 |
|---|---|---|
| 脚本结果 | 返回 1 | 报错，`invalid reservation quota` |
| 库存 | 10 | 9 |
| 已占用配额 | `nan` | `nan` |
| pending 里的预约 | 没了 | 还在 |
| Hash 里的 `rollback_done` | `1` | 没写 |
| 独立回补完成标记 | 有 | 没有 |
| 请求映射 | 没了 | 还在 |

我本来担心的是，配额坏了，这笔预约一直待在 pending 里，对账任务每来一次就给我加一份库存。

这回倒好。

配额还坏着，它把「退完了」写了两遍。

一遍写在 Hash 里，一遍单独写了个 key。

再去 pending 里找它。

没了。

## 那我先减配额，再加库存呢？

换一下顺序。

```lua
redis.call('DECR', userAcquiredKey)
redis.call('INCR', stockKey)
```

这回就算配额是 `01`，第一行就报错了，库存肯定没动。

好。换一组数据。

```text
库存    9223372036854775807
配额    1
```

`Long.MAX_VALUE`。

先别管我上哪儿找这么多张券（笑），拿它就是为了让第二条命令执行失败。

按上面两行推一下，配额从 1 减到 0，接下来库存加一，溢出了。

刚才是库存退了，配额没退。

现在是配额退了，库存没退。

所以实际回归里还专门加了条 `overflowingStockMustNotConsumeQuota`。让库存加一确实会溢出，再看脚本报错以后，用户这份配额还在不在。

那先把回补完成标记写上呢？

这个更省事。

假设还是上面那个会溢出的库存。第一次进来，先写「7 号预约已经退完了」，然后加库存的时候报错。

等把库存数据修好，第二次进来看到完成标记。

退过了，走吧。

这倒是绝对不会多退了。

我那一份呢？

## 最后怎么改的？

再贴一下最终提交里实际执行加减的部分。

```lua
local decrementQuota = userAcquiredHeld == '1' and hasPositiveQuota(redis.call('GET', userAcquiredKey))
if stockHeld == '1' then
    redis.call('INCR', stockKey)
end

if decrementQuota then
    redis.call('DECR', userAcquiredKey)
end
```

顺序没变。先加库存，再减配额。

前面多算了一个布尔值，`decrementQuota`。

如果这笔预约没占配额，`and` 后面都不用走。

占了，再去看一下配额原文。

```lua
local function hasPositiveQuota(raw)
    if not raw or raw == '0' then
        return false
    end
    local negative = raw:sub(1, 1) == '-'
    local limit = negative and '9223372036854775808' or '9223372036854775807'
    local digits = #raw <= 20 and raw:match('^%-?([1-9][0-9]*)$')
    if not digits or #digits > 19 or (#digits == 19 and digits > limit) then
        error('invalid reservation quota: expected a Redis signed 64-bit integer', 0)
    end
    return not negative
end
```

一个叫 `hasPositiveQuota` 的函数，干嘛写这么长？

因为我想要三个结果。

| 读到什么 | 接下来怎么办 |
|---|---|
| 合法的正整数 | 等会儿要 `DECR` |
| key 不存在、`0`、合法的负整数 | 沿用原来的处理，不减配额 |
| `invalid`、`01`、`nan`、`+1`、`-0`、小数、越界值等 | 直接报错，这次回补先别往下走 |

刚才那个 `nan`，到 `raw:match` 这儿就过不去了。

我把修复后那笔预约的配额从 `nan` 改回 `1`，别的都没动，又调了两次。第一次返回 1，库存回到 10，配额归零。第二次返回 0，库存还是 10，配额还是 0。

那我能不能省掉这个 `error`，表里非法值那一行也返回 `false`？

回头看一下调用方。

`decrementQuota` 是 `false`，只能让后面那个 `DECR` 不执行。

只要 `stockHeld` 还是 `'1'`，库存照加。再往下，完成标记照写，pending 照删。

到时候我把配额修好，想让对账任务把刚才没退完的那半截接着退。

它上哪儿找这笔预约去？

所以配额坏了得明确报错。这里顺便保留了原来对于缺失和非正计数的处理规则，至于一笔业务为什么会出现负配额，得另外查。

### 怎么又在比字符串？

上篇的预约 ID 转了一次 `tonumber`，俩 ID 变成了一个。

这篇好歹是在处理一个真的要拿来加减的数了，怎么还不肯转？

看两个相邻的数。

```text
9223372036854775807
9223372036854775808
```

上面这个可以交给 Redis 做 `DECR`。

下面这个作为正整数，已经超过有符号 64 位整数的上限了。哪怕减掉 1 以后刚好能装下，也得先能读进来。

拿 Lua number 去分这俩数，又要碰到上篇那个精度问题了。

所以这里先把单独的 `0` 处理掉，再看有没有负号、剩下的数字有没有前导零、长度是多少。正好 19 位才需要跟上限做字符串比较。

负数那边多出来的一个数留给 `-9223372036854775808`，所以代码里有两个 limit。

最后我只留了个「等会儿要不要减」的判断。

真要减的时候，让 Redis 拿着原来的整数自己减。

回归里有一组数我挺喜欢的。

```text
原始配额    9007199254740993
回补之后    9007199254740992
```

`2^53 + 1`。

这要是先转成 Lua number，光读进去，局部变量里的数看着就已经替我减完了（笑）。

当然，跟刚才的 `01` 一样，这时候 Redis 里存的原文还没动。

### 为啥不顺便把库存也 GET 出来校验一遍？

拿两边都持有的正常回补分支来说，`INCR` 是第一条写命令。

库存类型不对、整数格式不对、加一会溢出，`INCR` 自己就会拒绝。这时候配额还没减，完成标记也没写。

还有个容易漏掉的情况。库存 key 要是压根不存在，[`INCR` 会把它当成 0，直接加到 1](https://redis.io/docs/latest/commands/incr/)。

至于这张券原来到底还剩多少份，`INCR` 可不知道。

等 `INCR` 成功，接下来要减的那个值，前面已经查过了。一个能表示的正整数减一，最小减到 0。

可万一刚检查完配额，还没来得及 `DECR`，有人把它改了呢？

哎，这时候终于轮到开头那个原子性上场了。

我这里库存和配额各用各的 key，检查和加减又都在同一次 Lua 调用里。其他客户端没法在这几行中间插进来改配额。

要是我先在 Java 里 `GET` 出来检查一遍，再单独调 Lua，就得重新回答这个问题了。

### 还有个跟配额没关系的改动

原来检查 pending 的代码长这样。

```lua
if ARGV[4] == '1' and not redis.call('ZSCORE', reservationPendingZsetKey, reservationId) then
    return 0
end
```

订单已经建出来了，后来又超时关闭，建单阶段的 pending 早就移除了。所以有些调用不要求这笔预约还在 pending 里，`ARGV[4]` 会传 `'0'`。

那上面这句话还会去查 `ZSCORE` 吗？

不会。

最后清理的时候呢？

```lua
redis.call('ZREM', reservationPendingZsetKey, reservationId)
```

这句照样执行。

假如这个 key 被写成了一个普通字符串，前面能一路加库存、减配额、写标记，到这儿才发现，哎，这东西怎么连个 ZSet 都不是？

还有条分支更短。Hash 里已经有 `rollback_done=1`，那就补写一个独立的 marker，再 `ZREM`。一样能写到一半才报错。

所以最后把前面那句拆开了。

```lua
local pending = redis.call('ZSCORE', reservationPendingZsetKey, reservationId)

if ARGV[4] == '1' and not pending then
    return 0
end
```

这个 member 可以不存在。

但你待会儿要让我对这个 key 执行 `ZREM`，那我得趁现在还没写东西，先看看这个 key 能不能当 ZSet 用。

这两条路径我都把 pending 故意设成了字符串测了一遍。报错以后，库存还是 9，配额还是 1，原来的请求映射还在，独立 marker 也没有被补写。

### 那后面几行呢？

顺着 `ZREM` 往上翻，我还看到这么一句。

```lua
redis.call('SET', rollbackMarkerKey, '1', 'PX', markerTtlMs)
```

哎，`markerTtlMs` 从哪儿来的？

我要是从 Java 那边传了个不合法的过期时间进来，库存加了，配额减了，等写完成标记的时候再给我报个错……

那这篇博客就可以从头写一遍了（笑）。

翻回脚本第 29 行。

```lua
local markerTtlMs = 604800000
```

哦，7 天。我自己写死在 Lua 里的，没走 `ARGV`。

顺手把剩下的也看了一遍。

要写 `HSET` 的那条路径，前面已经用 `HGET` 读过这个预约 Hash 了。要是 key 类型不对，读的时候就会报错。脚本入口也检查了 6 个 key 和至少 3 个参数，`HSET` 要用的 `finalStatus` 和 `failReason` 都在里面。

最后那句 `DEL` 删的是请求映射。这个 key 是什么类型，甚至还在不在，都不耽误我调 `DEL`。

这么一行一行往回翻，其实就想找一件事。

**有没有哪个值，我得等库存都加完了，才头一回知道它能不能用？**

## 修改之后再跑一遍，还是报错

这次报错的内容还变长了。

```text
ERR invalid reservation quota: expected a Redis signed 64-bit integer
```

挺好，这回是我自己让它报的。

再回到开头那个有两次循环的测试。用同一个预约 ID，连着调两次，中间不重置数据。

两次都失败以后，**只把测试里改坏的配额从 `invalid` 恢复成原来的 `1`**。库存、Hash、pending、完成标记，一个都不碰。

然后再调两次。

这是修复后 Redis 7.2.13 的实际读数。

| 操作 | Lua 结果 | 库存 | 已占用配额 | pending 里 7 的 score | 独立完成标记 |
|---|---|---:|---|---|---|
| 准备好数据 | — | 9 | `invalid` | 1.0 | 无 |
| 第一次回补 | 报错 | 9 | `invalid` | 1.0 | 无 |
| 第二次回补 | 报错 | 9 | `invalid` | 1.0 | 无 |
| 只修正配额，再回补 | 1 | 10 | `0` | 查不到 | `1` |
| 原样再来一次 | 0 | 10 | `0` | 查不到 | `1` |

前两次还断言了请求映射、Hash 里的预约 ID、预约状态和两个持有标志都没变。

第三次成功之后，顺手查了一下完成标记还剩多久。

```text
PTTL    604799998
```

7 天差 2 毫秒。

第四次为什么能拦住，靠的就是这 7 天吗？

看一下前面那句 `if`。我这里用的是要求 pending 存在的入口。第三次已经把 7 移出去了，第四次连查这个 marker 的地方都没走到。

所以测试里还有一条，成功退完以后，主动把这个预约的 Hash 和 marker 都删掉，模拟它俩过期。再往原来的请求 key 上放一个新值，重放旧的失败回补。

```java
assertThat(release()).isZero();

assertThat(redis.template.opsForValue().get(keys.get(1))).isEqualTo("10");
assertThat(redis.template.opsForValue().get(keys.get(2))).isEqualTo("0");
assertThat(redis.template.opsForValue().get(keys.get(3)))
        .isEqualTo("new-reservation-request");
```

库存没多加，配额没多减，连后来那条请求记录也没被顺手删掉。

这个结论有个前提，走的是刚才那个要查 pending 的入口。不能拿它去证明所有入口在任意时间重放都安全。

## 谁这么闲，同一笔失败的预约还给我退两次？

我有。

我专门写了个定时任务干这个事。

```text
SeckillRedisReconcileTask
```

我这边建单消息进了死信队列以后，失败处理服务会拿着消息 ID 回查建单 Outbox，找到对应的预约。

假设现在还没建出订单，这次失败处理也确实抢到了这笔预约的状态更新权，接下来大致这么走。

```text
MySQL 预约 RESERVED → FAILED
            ↓
        事务提交
            ↓
        afterCommit
            ↓
  rollbackPendingHold(...)
            ↓
     Redis 回补 Lua
```

注意 `afterCommit` 的位置。

这里我又用 MySQL 8.0.46 和 Redis 7.2.13 做了一组联合测试。前面测 7 号预约的时候，我直接准备好了预扣快照。这次另起一笔，从库存 10 开始，先跑项目实际的预扣 Lua，再走预约和 Outbox 的落库逻辑。

然后把配额改坏，从 `SeckillReservationFailureService.closeDeadLetter` 进来。下面摘几行断言。

```java
assertThatThrownBy(() -> failure.closeDeadLetter(hold.message()))
        .isInstanceOf(DataAccessException.class)
        .hasRootCauseInstanceOf(RedisCommandExecutionException.class);

var committed = reservations.getByReservationId(hold.id());
assertThat(committed.getStatus()).isEqualTo(ReservationStatusEnum.FAILED);
assertThat(committed.getOrderId()).isNull();
assertThat(committed.getInstanceId()).isNull();
assertUnreleased(hold);
```

你看，调用方拿到了异常。

我再去查数据库，预约已经是 `FAILED` 了。

这俩断言就挨着写，而且都能过。

因为失败状态已经提交了，后面执行 Redis 回补才出的错。这时候 MySQL 里能查到建单失败，Redis 里还能查到这笔预扣。

当初留着 pending，就是想让后台扫到这种预约，再试一次。

于是测试继续。

```java
reconcile.reconcileOrphanReservations();
assertUnreleased(hold);

redis.opsForValue().set(hold.quota(), "1");

reconcile.reconcileOrphanReservations();
assertRecovered(hold);

reconcile.reconcileOrphanReservations();
assertThat(failure.closeDeadLetter(hold.message())).isTrue();
assertRecovered(hold);
```

这里为了控制顺序，测试把扫描门槛设成了 0，直接调用实际的对账方法。最后一次也是重新进入死信处理服务。这条用例没有等 RabbitMQ 自己重投。

第一遍对账的时候配额还坏着，日志里能看到错误，库存还是 9。

只还原配额，第二遍对账，库存回到 10，配额归零，Hash 里 `rollback_done=1`，独立 marker 也有了，pending 移除。

再扫一遍，再把原来的失败事件送到服务里。

库存还是 10。

### 哎，最后那个 true 是啥意思？

把最后两行再拿出来看一眼。

```java
assertThat(failure.closeDeadLetter(hold.message())).isTrue();
assertRecovered(hold);
```

明明第二遍对账就已经退完了，怎么这回处理死信还给我返回了个 `true`？

我顺着 `closeDeadLetter` 往下翻，它最后调的是 `closeReserved`。

预约还在 `RESERVED` 的时候，得先抢到把它改成 `FAILED` 的机会。可要是查出来已经是 `FAILED` 或者 `CLOSED` 呢？

也允许接着走。

想想第一次抛异常的时候，MySQL 里留下来的是什么状态？

`FAILED`。

我要是一看见 `FAILED` 就直接走人，刚才那笔 Redis 还没退成功的预约，等死信再来的时候就没机会接着退了。

再看 `closeReserved` 的最后几行，省略一下入参和异常信息。

```java
voucherUtils.afterCommit(() -> {
    Long result = redisRepair.rollbackPendingHold(...);
    if (result == null || (result != 0L && result != 1L)) {
        throw new UnresolvableSeckillDeadLetterException(...);
    }
});
return true;
```

注意这个 `true` 写在哪儿。

它在回调外面。这里的 `true` 表示这笔预约符合失败处理条件，已经登记了事务提交后要做的回补。回调里拿到 Lua 返回的 0 或者 1，Java 都接受。

那要是回调里抛异常呢？

往上翻一下，第一次调用写的就是 `assertThatThrownBy`。在这个测试里，异常照样传出来了。

这次重放之前，我已经查过了，pending 里没它了。按前面那个 `requirePending` 分支走，Lua 到这儿就会返回 0。这条联合测试没有单独打印这一次的 Lua 返回值。

所以我在 Java 这边拿到一个 `true`，能知道这次失败处理正常返回了。

至于这回到底又给我加了几份库存？

还得看下一行的 `assertRecovered(hold)`。

MySQL 呢？

第一次提交的时候是 `FAILED`，等库存都退好了，预约还是 `FAILED`。

所以我要是写个集成测试，处理完死信以后去数据库查一下，预约失败了没？

失败了。

好，测试通过。

那前面从库存 9 到库存 10 的这一整段，我又给漏过去了。

## 之前不是还测过并发回补吗？

测过，而且这条测试在修复前就有了。

8 个线程，一共提交 24 次回补。拿一个 `CountDownLatch` 让它们一起起跑，最后把每个 `Future` 的结果取回来相加。

正常情况下，只有一次返回 1，其他调用返回 0。加起来等于 1，最后再去查库存和配额。

这个测试挺有用的。

但先看一下它准备的配额是多少。

```java
redis.template.opsForValue().set(keys.get(2), "1");
```

1。

那就算 24 个请求都到了 Redis，第一个进去的也能顺顺当当地加库存、减配额、写完成标记、移出 pending。

第二个进去的时候，第一个早就把活儿干完了。

这次能把旧代码跑红的条件反而简单得多。

一个线程，一笔预约，一个 `invalid`。

连第二次都没调，测试已经挂了。

后来我又加了一条两个线程同时回补异常预约的用例。两个调用都得拿到预期异常，主线程也得把两个结果都收回来。最后去查 Redis，库存还是 9，原始异常配额、请求映射、pending 和预扣快照都还在。

## 这次实际测到了哪儿

这次是我给 CouponFlow 做 Baseline V2 冻结前整改里的 R01。时间上比上一篇查 ID 碰撞还早。

生产代码只改了 `rollbackSeckillReservationHold.lua`。另外扩了 `SeckillPendingHoldRollbackIT`，加了 MySQL 和 Redis 联合测试 `SeckillReservationRollbackRecoveryIT`。

```text
修复前    f0d156a2533952456654df5318544ee7a4e1bb5f
修复后    8831f3cd4a0ee191168ef83462e88e7cc5890292
```

R01 当时的专项回归是 91/91，完整 `mvn clean verify` 是 554/554。`nan` 那组是写博客时在本机 Redis 8.10.2 上补做的，没算进当时的回归，也没在 7.2.13 上单独测过这个值。

配额是我在隔离环境里故意改坏的。这次能回答的是，给旧脚本这么一份数据，它会干什么。至于真实业务环境里有没有出现过这样的数据、有没有因此多退过库存，我没有这方面的证据。

修完以后，能提前识别的这几类输入错误会在写库存之前报出来。假如 Redis 本身在执行过程中出了故障，或者要查一份连原始预扣和释放历史都说不清的旧数据，那还得另外分析。

## 收束

再看一眼开头那条断言。

```text
expected: "9"
 but was: "10"
```

假设我只把第一次调用前后的库存记下来，贴到博客里。

```text
调用前    9
调用后   10
```

多漂亮。

只看这两个数，旧脚本第一次报错，跟新脚本修好配额以后第一次成功，给我交了份一模一样的作业。

以前我会想，再补一条断言。再回补一次，看看还是不是 10。

现在我得在捕获异常的那一行下面，先查一次。

**刚才那次说自己没退成功的，退了多少？**

再回到上一篇那笔 C。

我当时敢把配额改坏，然后放心地去测对账任务，是因为在那之前，我已经把这件事单独测过了。配额坏着的时候，回补两次，库存两次都是 9。

所以等我把配额改回 1，看到对账把库存从 9 加到 10，我才知道这一份到底是谁退的。

上篇欠的那个坑，这篇还是没填。

旧的异常 member 得留着，C 这样的预约也得留着等下一次对账。

要是前面那种一直处理不了的记录攒够了 200 条，每次对账又刚好只取前 200 条呢？

第 201 条要等到啥时候？
