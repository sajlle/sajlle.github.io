---
title: BugFix｜我把 instance_id 改了个名字，Flyway 怎么还给我报了个 PASS？
date: 2026-12-28 10:15:11
categories:
  - [BugFix]
  - [技术手记]
tags:
  - Flyway
  - MySQL
  - 数据库迁移
  - Spring Boot
  - 集成测试
---

## TL;DR

- 我把预约表里的 `instance_id` 改名叫 `previous_instance_id`。Flyway 校验了 53 个版本，过了。让 Spring Boot 把数据库初始化那一段再跑一遍，也过了。我的测试挂了。
- 写这篇的时候，我又起了个小库。表没动，给建表脚本加了一行注释，`-- 我什么也没改`。这回 Flyway 不干了。
- 回到 R12 那批隔离测试库，挑两个出来查迁移历史。V50 的文件名一样，校验和一样，`success` 都是 1。一个库里，V50 给我加了个 `BIGINT`。另一个库里，V50 给我查了个 1。

## 上一篇最后那四个字母，谁打的？

{% post_link BugFix｜第一个用户注册成功，第二个直接-500 上一篇 %}写到最后，我把预约表里发券用的那一列改了个名字，问 Flyway，校验过得了吗？

```text
PASS
```

我去翻了下当时的日志，想把 Flyway 回我的那行原话摘过来。

翻到了。

```text
12:38:06.978 [main] INFO org.flywaydb.core.internal.command.DbValidate -- Successfully validated 53 migrations (execution time 00:00.006s)
R12 READ {"data":"PASS","phase":"drift-validate","scenario":"r12_lost"}
```

哎，怎么是 `R12 READ`？

```java
latest.validate();
emit(name,"drift-validate","PASS");
```

……

**我打的。**

哈哈哈哈哈。

我这项目里，建表、添列这些 SQL 文件，前头都编了号，V1、V2，一直编到 V53。Flyway 管着按版本跑这些文件，跑完往库里的 `flyway_schema_history` 记一笔。

`latest` 是我配到 V53 的那个 Flyway 对象。`validate()` 返回值是 `void`。它没抛异常，往下走了一行，我给它打了个 `PASS`。

我还挺严谨的，怕它没看清，后头又让它校验了一回。

把这个库的几行拎出来，省掉中间一大坨建表语句、连接信息和日志前缀。三行 `Successfully validated` 我都留着了。

```text
12:38:06.919  Successfully applied 53 migrations to schema `r12_lost`, now at version v53
12:38:06.978  Successfully validated 53 migrations
              R12 READ {"data":"PASS","phase":"drift-validate","scenario":"r12_lost"}
12:38:07.035  Successfully validated 53 migrations
12:38:07.038  Current version of schema `r12_lost`: 53
12:38:07.038  Schema `r12_lost` is up to date. No migration necessary.
              R12 READ {"data":"STARTED","phase":"boot","scenario":"r12_lost"}
12:38:07.068  Successfully validated 53 migrations
              R12 READ {"data":"PASS","phase":"validate","scenario":"r12_lost"}
```

中间多出来那回是 Spring Boot 做数据库初始化，跑 `migrate()` 的时候校验的。

再往下翻，翻到我这个用例。

```text
java.lang.AssertionError:
[Boot must reject LOST]
Expecting actual not to be null
```

我都把列名给改了，查不着 `instance_id`，你还嫌它给我个 `null`？

我看了一下第 207 行。

```java
assertThat(failure).as("Boot must reject "+shape).isNotNull()
```

这个 `null`，说的是 `failure`。

**我在等它启动报错。它启动成功了。**

## 改的哪一列？

{% post_link BugFix｜我给支付回调做了幂等，为什么同一笔交易还能给两个人发券？ 第五篇 %}里我老爱贴一张表。支付单怎么样了，订单怎么样了，预约怎么样了，最后数数发了几张券。

有时候查出来就一张，我还得再看一眼它的 ID。

拿这回数据库迁移专项里，正常发券的那笔给你看一下。

```text
预约 ID    7583506828357533709
订单 ID    7583506828357533710
支付单 ID  7583506828357533711
券实例 ID  7583506828357533712
```

四个号都挨着。打字的时候我还专门回去看了一遍，生怕最后两位抄串了。

| 什么时候查的 | 预约状态 | 预约上的 instance_id | 查到几张券 |
| --- | --- | --- | ---: |
| 还没送支付成功通知 | ORDER_CREATED | NULL | 0 |
| 送完第一回 | ISSUED | `7583506828357533712` | 1 |
| 原来的通知再送一回 | ISSUED | `7583506828357533712` | 1 |
| 同一笔支付，换个通知 ID 再来 | ISSUED | `7583506828357533712` | 1 |

渠道是我本地模拟的，预约和券实例从 MySQL 里读的。先把这笔记在这儿，**它用的是列长得好好的库**。

这张表的第三列，就在 `tb_seckill_reservation` 里。

订单建好了，还没发券，我总不能让人家先填个券实例 ID 上来吧。等券真发了，`WxPayNotifyServiceImpl` 里有这么一段。

```java
int rows = seckillReservationMapper.updateReservationStatusAndInstanceId(
        instance.getId(),
        ReservationStatusEnum.ORDER_CREATED.getDescription(),
        ReservationStatusEnum.ISSUED.getDescription(),
        LocalDateTime.now(),
        reservation.getReservationId()
);
SeckillReservation latest = seckillReservationMapper.getByReservationId(reservation.getReservationId());
```

我把 Mapper 里两条 SQL 断个行。

```sql
UPDATE tb_seckill_reservation
SET instance_id = #{voucherInstanceId},
    status = #{toStatus},
    updated_at = #{now}
WHERE reservation_id = #{id}
  AND status = #{fromStatus}
```

```sql
SELECT * FROM tb_seckill_reservation
WHERE reservation_id = #{reservationId}
```

你看，我刚给它填上，扭头就又查了一遍。

后面判断这笔预约是不是真绑上了刚发的那张券，还有这么个条件。先搁这儿，一会儿用得上。

```java
Objects.equals(instance.getId(), latest.getInstanceId())
```

### 回到刚才那个叫 lost 的库

12 月 14 号，我在给 CouponFlow 做 Baseline V2 冻结前的数据库迁移验收。这一项当时编了个号叫 R12。专门拿 MySQL 8.0.46 起了批隔离测试库，自己模拟了几种手工改过表的情况。

`r12_lost` 是其中一个。开始的时候一张表也没有。我先让 Flyway 从头跑到 V53，预约表还是空的，再执行这句。

```sql
ALTER TABLE tb_seckill_reservation
RENAME COLUMN instance_id TO previous_instance_id
```

然后插了两条合成的预约。把当时按实际列名读回来的 14 列裁一裁。

| reservation_id | status | order_id | previous_instance_id |
| --- | --- | --- | --- |
| `7000000000000000001` | RESERVED | NULL | NULL |
| `7000000000000000002` | RESERVED | NULL | NULL |

这俩 `NULL` 挺合理的。连订单都还没有呢。

可是，我现在让你拿这个库，给我填一下刚才那张表。

```sql
SELECT reservation_id, instance_id
FROM tb_seckill_reservation;
```

你往上翻一下表头。

哎。

这句是我写文章的时候摆出来给你看的。当天我拿 `ApplicationContextRunner` 跑了 Spring Boot 的 Flyway 自动配置，开头那个 `STARTED` 说的就是这个小上下文。没把整个交易系统拉起来，也没往这个坏库里送支付通知。

那 Flyway 刚才到底校验了个啥？

## 我给它加了一行注释

写到这儿，我有点想把这事儿倒过来试一遍。

我动你的表，你没意见。

那我不动表，动一下你的文件呢？

下面这段是写博客的时候另外跑的。跟 12 月 14 号那批库分开。还是当时那个 MySQL 8.0.46 镜像，用当时测试里的 Flyway Core 9.22.3，另外起个临时空库。没动项目里任何一个迁移文件。

我自己给它写了个 `V1__demo.sql`。整个文件就下面这一行。

```sql
CREATE TABLE demo (id INT PRIMARY KEY, instance_id BIGINT DEFAULT NULL);
```

让 Flyway 迁移完。往里放一行。

```sql
INSERT INTO demo VALUES (1,101);
```

101，上篇给 `READ` 用完，这篇借我当一下券号（笑）。

先查迁移历史。

```sql
SELECT version, checksum, success FROM flyway_schema_history;
```

```text
version    checksum      success
1          -833197679    1
```

`validate()`，过了。

然后我在文件末尾，另起了一行，写了句大实话。

```sql
-- 我什么也没改
```

保存。没再执行这个 SQL 文件。重新从这个目录加载 Flyway，还是调 `validate()`。

```text
FlywayValidateException Validate failed: Migrations have failed validation
Migration checksum mismatch for migration version 1
-> Applied to database : -833197679
-> Resolved locally    : 1036659176
```

哈哈哈哈，我这句注释刚写完就让人抓了个现行。

我把两次 `SHOW CREATE TABLE demo` 拿到的建表语句摆到一块儿，一字不差。查出来也还是 `1`、`101`。

好，先别删注释。

```sql
ALTER TABLE demo RENAME COLUMN instance_id TO previous_instance_id;
```

再校验。还是刚才那两串数，一个都没变。

接下来我就干了一件事儿。

**把「我什么也没改」删了。**

表呢？

没给它改回去。

| 按我动手的顺序 | 文件里那句注释 | MySQL 里第二列叫什么 | `validate()` |
| --- | --- | --- | --- |
| 刚建好 | 没有 | instance_id | 通过 |
| 写了句大实话 | 有 | instance_id | 校验和不一致 |
| 又去改了个列名 | 有 | previous_instance_id | 校验和不一致 |
| 把大实话删了 | 没有 | previous_instance_id | 通过 |

这四回，库里 V1 那条历史的 `checksum` 一直是 `-833197679`。

最后一回刚过，紧跟着，我真去查了。

```sql
SELECT instance_id FROM demo;
```

这回把 JDBC 异常的错误号、SQLState 和消息打在了一行。

```text
1054 42S22 Unknown column 'instance_id' in 'field list'
```

要是我每回都把表和文件一起改，再一起改回来，这个实验能写成一句什么话呢？

> 表改坏了，Flyway 能查出来。改回去以后，就好了。

你别说，挑上面第一行和第三行看，还真对得上。

### 那个负数是怎么算出来的？

我去翻了下这版 Flyway 的 [`ChecksumCalculator`](https://raw.githubusercontent.com/flyway/flyway/flyway-9.22.3/flyway-core/src/main/java/org/flywaydb/core/internal/resolver/ChecksumCalculator.java)。摘两句，中间省了几行。

```java
final CRC32 crc32 = new CRC32();
```

```java
crc32.update(line.getBytes(StandardCharsets.UTF_8));
```

它一行行读资源。轮到我这句注释，也往里算。最后把 `crc32.getValue()` 转成了 Java 的 `int`，所以前面还能看见个负号。

既然都只有一两行，我又在外面拿 Python 算了一遍。

```python
import zlib

sql = "CREATE TABLE demo (id INT PRIMARY KEY, instance_id BIGINT DEFAULT NULL);\n"

def checksum(text):
    n = zlib.crc32("".join(text.splitlines()).encode("utf-8"))
    return n if n < 2**31 else n - 2**32

print(checksum(sql))
print(checksum(sql + "-- 我什么也没改\n"))
```

```text
-833197679
1036659176
```

我算这两个数的时候，连 MySQL 都没连。

这十来行 Python，我就拿来核对加注释前后那两个数。这版实现读行的时候不会把行尾换行符一起喂进去，首行还有 BOM 处理。别把这十来行拿走，给所有迁移文件当校验工具使。

Flyway 的 [Validate 文档](https://documentation.red-gate.com/flyway/reference/commands/validate)里讲的，正是拿现在能找到的迁移，跟库里记下来的迁移历史核对。除了刚才碰到的校验和，还有名字、类型、版本能不能对应上这些事儿。

开头那行日志，我现在再读一遍。

```text
Successfully validated 53 migrations
```

我盯着那个 53 看了半天，怎么就没往后多看一个单词呢。

`migrations`。

我怎么就顺手给它翻译成「表没问题」了呢？

## 那只要我迁移完了，别再手欠改表，不就行了？

要真就我刚才手欠那一下，这篇写到上头就能收工了。

可 R12 当初让我去查的，偏偏是列名一字不差的那种。

V50 的注释里写了句「只在个别手工改过表的库里存在」。我当时得弄明白，要是有人比我早一步加了个 `instance_id`，轮到我的迁移脚本来加，怎么办？

### 先找找我在哪儿加的

```text
V26__alter_tb_seckill_reservation_add_instance_id.sql
```

这文件名起的，多好找。

点进去。

```sql
-- V26__alter_tb_seckill_reservation_add_instance_id.sql
-- 修改秒杀预约表，添加设备ID字段

ALTER TABLE `tb_seckill_reservation`
    ADD COLUMN `device_id` VARCHAR(255) COMMENT '设备ID' ;
```

……行。

那我把文件名里那个 `instance_id` 改成 `device_id`，不就对上了吗？

我又去翻了下 `r12_lost` 的迁移历史。第 26 条，摘三项。

```text
version       26
description   alter tb seckill reservation add instance id
checksum      1573794187
```

……它还给我记着呢。

我要是光改文件名，里头那几行 SQL 一个字都不动，`1573794187` 倒是能对上。

可这版 Flyway 会[把文件名后半截拆出来](https://raw.githubusercontent.com/flyway/flyway/flyway-9.22.3/flyway-core/src/main/java/org/flywaydb/core/internal/resource/ResourceNameParser.java)，下划线换成空格。轮到这个已经跑过 V26 的库再校验，历史里写着 `add instance id`，手上拿的是 `add device id`。

校验和那关过去了，底下还有个 [`descriptionMismatch`](https://raw.githubusercontent.com/flyway/flyway/flyway-9.22.3/flyway-core/src/main/java/org/flywaydb/core/internal/info/MigrationInfoImpl.java) 等着我。

这段是我照着 9.22.3 的源码推的，V26 我没真去改。

**合着我把表里那列的名字改错了，它没意见。我想把文件名里那个改对了，它倒有意见了。**

算了，先让它叫着吧（笑）。

我又往下翻了 24 个版本。

```text
V50__add_instance_id_to_tb_seckill_reservation.sql
```

这回点进去先看正文。

```sql
SET @coupon_reservation_instance_id_exists = (
    SELECT COUNT(1)
    FROM `information_schema`.`columns`
    WHERE `table_schema` = DATABASE()
      AND `table_name` = 'tb_seckill_reservation'
      AND `column_name` = 'instance_id'
);

SET @coupon_add_reservation_instance_id_sql = IF(
    @coupon_reservation_instance_id_exists = 0,
    'ALTER TABLE `tb_seckill_reservation` ADD COLUMN `instance_id` BIGINT DEFAULT NULL COMMENT ''发券成功后绑定的券实例ID'' AFTER `order_id`',
    'SELECT 1'
);

PREPARE coupon_add_reservation_instance_id_stmt FROM @coupon_add_reservation_instance_id_sql;
EXECUTE coupon_add_reservation_instance_id_stmt;
DEALLOCATE PREPARE coupon_add_reservation_instance_id_stmt;
```

前头那几个变量名字太长了。扔掉变量，我听着像这么一段对话。

> 有叫 `instance_id` 的吗？
>
> 没有。
>
> 那我给你加个 `BIGINT`，默认 `NULL`，放 `order_id` 后头。

要是有呢？

> 有。
>
> 哦。

那个「哦」，我还真在日志里找着了。

### 你猜哪个 1 是我查的？

回到 12 月 14 号修之前那批库。另起一个叫 `r12_text` 的，先让 Flyway 跑到 V49。这个时候，照原来的迁移一路跑下来，预约表里还没有 `instance_id`。

我抢在 V50 前面，给它添了一列。

```sql
ALTER TABLE tb_seckill_reservation
ADD COLUMN instance_id VARCHAR(64) NULL
```

插两条预约。专门挑了俩值。

```text
000129
legacy-α-42
```

一会儿要是谁好心把头一条给我转成了 129，我可看得出来啊。

让 Spring Boot 接着往下跑。把 V50 前后那一小截摘过来。省掉线程名、类名，表格我给它原样留着。

```text
12:37:51.814  Executing SQL callback: beforeEachMigrate -
12:37:51.815  +---+
| 1 |
+---+
| 1 |
+---+

12:37:51.816  Migrating schema `r12_text` to version "50 - add instance id to tb seckill reservation"
12:37:51.817  +---+
| 1 |
+---+
| 1 |
+---+

12:37:51.824  Executing SQL callback: beforeEachMigrate -
12:37:51.825  +---+
| 1 |
+---+
| 1 |
+---+

12:37:51.825  Migrating schema `r12_text` to version "51 - agent work claim owner"
```

好家伙，仨小表。

我还得先去翻一下 `beforeEachMigrate.sql`。这家伙每个版本跑之前都要出来一趟，管的是 V7 到 V8 中间一条外键的事儿。到我这儿，早没它什么事儿了，它也给我来个 `SELECT 1`。

头一张，是 V50 跑之前它查的。

最后一张，是 V51 跑之前它查的。

**夹在中间，51 秒 817 毫秒那张，才是我的。**

而且别看我前头写了个 `COUNT(1)`，那个数让我用 `SET` 装到变量里去了。打出这张小表的，是下面那个写死了的 `SELECT 1`。

换个库，叫 `r12_missing`。这回我老老实实等到 V49，插两条没填实例 ID 的预约。不给它加列。

同一段日志，这回我把小表省了，你看时间。

```text
12:37:42.641  Executing SQL callback: beforeEachMigrate -
12:37:42.642  （一张小表）
12:37:42.643  Migrating schema `r12_missing` to version "50 - add instance id to tb seckill reservation"
12:37:42.655  Executing SQL callback: beforeEachMigrate -
12:37:42.657  （一张小表）
12:37:42.657  Migrating schema `r12_missing` to version "51 - agent work claim owner"
```

哎，中间那张没了。

我总不能以后上班了，验收数据库迁移，搬个小板凳坐这儿数 1 吧（笑）。

去查库。

```sql
SELECT version, script, checksum, success, execution_time
FROM flyway_schema_history
WHERE version = '50';
```

两个库查到的 `script` 都叫 `V50__add_instance_id_to_tb_seckill_reservation.sql`。下面把历史表和实际的列放一块儿。最后两列是我另外读的。

| 库 | version | checksum | success | execution_time（ms） | 实际列类型 | 两条预约里的值 |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| r12_missing | 50 | -892613157 | 1 | 8 | bigint | NULL、NULL |
| r12_text | 50 | -892613157 | 1 | 3 | varchar(64) | `000129`、`legacy-α-42` |

两边都从 V49 跑到了 V53。改错列名的那个 `r12_lost`，历史里 V50 的校验和多少？

```text
-892613157
```

我把 V50 那个文件也拿给刚才那几行 Python 算了下。也是这个数。

你看，光是「预约表里没留下我要的那列」，我手里就有两种来路了。

`r12_lost` 里，V50 好好给我加过。后头让我给改名了。

`r12_text` 里，**从头到尾，V50 都没给我加过那列 `BIGINT`。**

这回我可没在迁移完以后碰它。

### 之前明明写过一个测试啊

我回去找 `MySqlBaselineIT`。

```java
@Test
void reservationInstanceIdMigrationShouldBeANoOpWhenTheColumnAlreadyExists() {
    assertThat(reservationInstanceIdColumns()).isEqualTo(1);

    jdbcTemplate.execute((java.sql.Connection connection) -> {
        ScriptUtils.executeSqlScript(connection, new ClassPathResource(
                "db/migration/V50__add_instance_id_to_tb_seckill_reservation.sql"));
        return null;
    });

    assertThat(reservationInstanceIdColumns()).isEqualTo(1);
}
```

这不，跑之前数一遍，跑完又数了一遍。

点进 `reservationInstanceIdColumns()`。把 Java 字符串拼起来。

```sql
SELECT COUNT(*) FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tb_seckill_reservation'
AND COLUMN_NAME = 'instance_id' AND DATA_TYPE = 'bigint' AND IS_NULLABLE = 'YES'
```

等会儿。

我在测试里，知道查它是不是 `bigint`，知道查它能不能空。

到了 V50，查到 `column_name = 'instance_id'`，我就收手了。

再看一眼测试的第一句。

```java
assertThat(reservationInstanceIdColumns()).isEqualTo(1);
```

我要是真把刚才那个 `VARCHAR` 库塞给这个测试，它连下面那句执行 V50 的机会都没有。

**我在动手之前，就已经要求人家长对了。**

所以这个测试能答的那个问题，也挺具体的。库里好好一列摆着，我把 V50 文件再执行一遍，会不会给我报重复列？

这个我还得留着。

这回在合规库上，我把「再跑一遍」也拆成了两件事。

| 我说的再跑一遍 | 实际干了什么 |
| --- | --- |
| 再走启动流程，再显式调 `latest.migrate()` | 后面这次 `migrationsExecuted` 是 0，V50 没重跑 |
| 拿 `ScriptUtils` 直接执行 V50 那个文件 | 真跑进去了。查着了列，走 `SELECT 1` |

两回我都把建表语句、列信息、预约行和迁移历史拿出来跟前头比了。都一样。

光拿第一回去证明第二回，那段 `IF` 连执行的机会都没捞着。

## 还差俩条件，抄过来呗

把测试里比 V50 多出来的两句抄过来。

```sql
AND DATA_TYPE = 'bigint' AND IS_NULLABLE = 'YES'
```

先不说已经跑过 V50 的库根本轮不到它再执行。就说刚才那张预约表里已经有个 `VARCHAR` 的情况。

加完这俩条件，`COUNT` 出来几条？

0。

0，走哪边？

```sql
ALTER TABLE `tb_seckill_reservation` ADD COLUMN `instance_id` ...
```

哎，名字还占着呢。

这是我照着 `IF` 推的。R12 这次，历史脚本我一行都没改。

我得先把「没有」跟「有，长错了」分开。再说，我那句 `COUNT` 真有这么靠谱吗？

我把这回专门赶在 V50 前头加的七种坏列，拿给那句老测试里的条件筛了一遍。下头这列 0 和 1 是照着实际读回的元数据算的，没挨个把老测试搬进去跑。

| 我提前加的 instance_id | 照老测试的条件能数到几列 | 旧版跑完到哪儿了 |
| --- | ---: | --- |
| `INT NULL` | 0 | V53 |
| `VARCHAR(64) NULL` | 0 | V53 |
| `BIGINT NOT NULL` | 0 | V53 |
| `BIGINT UNSIGNED NULL` | 1 | V53 |
| `BIGINT DEFAULT 17` | 1 | V53 |
| `BIGINT GENERATED ALWAYS AS (voucher_id + 1) STORED` | 1 | V53 |
| `BIGINT NULL INVISIBLE` | 1 | V53 |

下面四个，连老测试开头那句断言都能给我过了。

### 先看看这个 17

我在给预约表插数据的时候，`SeckillReservationMapper.xml` 里有这么一句。

```xml
<if test="instanceId != null">instance_id,</if>
```

没发券。我这边是 `null`，干脆不带这列。那 MySQL 往里填什么，就得看表是怎么建的了。

要是默认值给了个 17，再回头看建单失败的时候，我在 Mapper 里给自己留的这两句条件。

```sql
AND status = 'RESERVED'
AND order_id IS NULL AND instance_id IS NULL
```

17，过得去吗？

先交代一下。我那个 `DEFAULT 17` 的实验里，特意往两行里填了长 ID，查的是原有的数据动没动。刚才说的「省掉这列会怎么样」是顺着 SQL 往下看的。别一会儿问我把那张 17 号券发给谁了（笑）。

旁边那个生成列，我让它拿 `voucher_id` 加 1。给它俩券模板号，801、802。预约里读出来的 `instance_id` 果然是 802、803。都还在 `RESERVED` 呢。

真发券的时候，我拿着 `7583506828357533712`，怎么往这个算式里填？

### UNSIGNED 有什么不好？我的券实例表用的就是啊

我特意回去看了一眼 `tb_voucher_instance` 的主键。

```text
column_type       is_nullable   column_key
bigint unsigned   NO            PRI
```

还真是。

预约表里记它的那列，V50 加的是有符号的 `BIGINT`。Java 这头，券实例的 `id` 和预约的 `instanceId`，我都用的 `Long`。

前面那串以 3712 结尾的券号，两边装起来都没问题。我拿无符号的预约列做实验，头一行专门放了这个数。

```text
18446744073709551615
```

另一行我填了个 `98`。

那头一行那个数，带回 Java，拿 `Long` 装得下吗？

我把 `Long.MAX_VALUE` 拿来摆它底下比一比。

```text
9223372036854775807
```

所以我查这两行的时候，用的是 JDBC 的 `getString`。就怕还没轮到我的检查，先让我自己的读数程序给弄坏了。

那你问我，既然两边记的是同一个券号，当初干吗没把它俩建成一样的？

哎，这俩地方的符号确实没对齐。我现在用 `Long` 发出来的正 ID，两边都装得下。可要是查着个 `BIGINT UNSIGNED` 我就给它过了，头一行那个数怎么办？

所以 R12 先照 V50 约好的有符号 `BIGINT` 来验。以后真要把两边对齐，已有的号怎么办、Java 怎么接、表怎么迁，得另外算。总不能我查着查着，顺手就替人家把那一行给转了。

还有个挺有意思的。我写 `BIGINT(19) SIGNED NULL` 那组，MySQL 8.0.46 实际给我读回来的 `COLUMN_TYPE` 就是 `bigint`。这个我给它过了。括号里那个 19 是整数显示宽度，也没给我多腾出一位来。

[MySQL 这两个字段的说明](https://dev.mysql.com/doc/refman/8.0/en/information-schema-columns-table.html)里，`DATA_TYPE` 只给类型名。所以你光盯着它看，`bigint unsigned` 那个 `unsigned` 就给看丢了。

### 最后一行，我把自己也给骗过去了

我在 `r12_invisible` 那个库里，给两条预约填的值分别是这俩。

```text
9223372036854775807
7581980508649684995
```

第二个号，要是你从{% post_link 我本来在测-RabbitMQ-死信，结果发现-Redis-把两个订单预约-ID-变成了同一个（笑） 第一篇 %}看过来，可能还有点眼熟。就是当时那个预约 A 的号。这儿拿同一个数字当测试值，填在了券实例 ID 那一栏，两回实验没共用数据。

列叫 `INVISIBLE`，这俩值我是怎么查出来的？

我去看了下当时写的取证代码。先从 `information_schema.columns` 按列的位置拿到所有列名，再挨个拼起来。

```java
var projection = columns.stream().map(row -> "`"+row.get("column_name")+"`").collect(Collectors.joining(","));
```

然后查。

```java
read(db,"SELECT "+projection+" FROM tb_seckill_reservation ORDER BY reservation_id")
```

这么长一串，我干吗不写个星号？

哎，我业务代码里就写的星号。

把刚才加注释那个 `demo` 小库拉回来。前面把人家列名改了，先还给人家。再给它设成不可见。

```sql
ALTER TABLE demo RENAME COLUMN previous_instance_id TO instance_id;
ALTER TABLE demo ALTER COLUMN instance_id SET INVISIBLE;
```

还是那一行，101 也没动。下面表头和每行的值，都是 JDBC 读回来的。

```sql
SELECT * FROM demo;
```

```text
id
1
```

```sql
SELECT id, instance_id FROM demo;
```

```text
id    instance_id
1     101
```

这一轮 `validate()` 也过了。我还去看了下 MySQL 怎么介绍它自己这列。

```text
DATA_TYPE    COLUMN_TYPE    IS_NULLABLE    EXTRA
bigint       bigint         YES            INVISIBLE
```

[MySQL 的不可见列](https://dev.mysql.com/doc/refman/8.0/en/invisible-columns.html)，点名查，给你。写个星号，不带它。

现在再把最前面发券那两句找回来。

```sql
UPDATE tb_seckill_reservation SET instance_id = ...
```

点名了。

```sql
SELECT * FROM tb_seckill_reservation WHERE reservation_id = ...
```

没点。

```java
Objects.equals(instance.getId(), latest.getInstanceId())
```

我更新的时候明明告诉过你是哪列，怎么读回来又指望你自己猜呢？

照这个 Mapper，第二句的结果集里连那列都没有，后面拿什么跟刚才的券号比？我自己查库的代码倒是很周到。我要只拿那两条查得着长 ID 的记录给你看，你可能也觉得我发券那儿读得着。

这一段，`demo` 的两条 `SELECT` 我跑了。拿不可见列跑一整笔支付，没跑。前头那张真的发了券的表，不能挪到这儿来。

## 我能不能赶在 V50 查那个 1 之前，先替它看一眼？

七个提前加错的，还有两个是迁移完才动手的。一个改成 `INT`，一个改名。九个库，原来的初始化全给放过去了。

要是我等迁移都跑完，起来一个定时任务再去看，像 `r12_text` 那种，V51、V52、V53 可就都跑完了。

我特意在旧日志里数了一下。

```text
Successfully applied 4 migrations to schema `r12_text`, now at version v53
```

这里头还有给支付交易归属加约束的 V53。人家跟我这列八竿子打不着。

我发现错了，说一句「那这次启动算失败，刚才改过的几张表麻烦你们都退回去」。翻一下 MySQL 那张[会隐式提交的语句清单](https://dev.mysql.com/doc/refman/8.0/en/implicit-commit.html)，`ALTER TABLE` 就在上头。前面几个版本的 DDL 可不会跟着我最后这个异常一起回滚。

可是我往前挪，先查一次，查不到就不让启动。

**那我这项目，空库头一回怎么起？**

### 查出来 0 条，先别着急

`r12_missing`，那批正常跑到 V49 的库里，我还盼着 V50 赶紧给我加上呢。

`r12_lost`，已经跑过 V50。我不改回列名，光把应用重启一百回，它都能回我一句 `No migration necessary`。

第三个库叫 `r12_limited`。这个是补上检查以后，又加的一条测试。

我好好跑完 V53，给两条预约也填上了实例 ID。然后换了个账号，只给它读迁移历史表的权限。

```sql
SELECT COUNT(*) FROM flyway_schema_history
```

53。

再让这个账号去 `information_schema.columns` 查预约表，按顺序把所有列都列出来。

0 条。

我换回原来那个账号，俩长 ID 都在。

| 哪个库 | 这个连接能查到几列叫 instance_id | 历史里有 V50 吗 | 我希望它怎么办 |
| --- | ---: | --- | --- |
| r12_missing | 0 | 没有 | 接着跑迁移，跑完我再查 |
| r12_lost | 0 | 有 | 先停 |
| r12_limited | 0 | 有 | 也先停 |

最后一个跟上头那个 `INVISIBLE` 还不一样。

`INVISIBLE` 那组我在元数据里查得到这一列，`EXTRA` 里明明白白写着 `INVISIBLE`。这个账号连预约表有哪几列都没看到。

所以我给后两组报的错里，特意留了半句。

```text
[MISSING] V50 already applied but column missing or not visible
```

我拿现在这个账号没看见。我要是把后头那几个词删了，跟人说「你这儿列没了，赶紧补一列」，人家换个账号就能把我叫回去。

### 我最后把检查塞哪儿了？

我这个项目用 Spring Boot 3.2.4，原来就是启动时自动跑 Flyway。翻了一下 [Spring Boot 文档第 9.5.1 节](https://docs.spring.io/spring-boot/docs/3.2.4/reference/html/howto.html)，它给留了个 `FlywayMigrationStrategy`。

我加了个 `ReservationSchemaMigrationStrategy`，标上 `@Component`。连上头那个 V50 的定义一块儿贴过来。

```java
private static final MigrationVersion V50 = MigrationVersion.fromVersion("50");

@Override
public void migrate(Flyway flyway) {
    var db = new JdbcTemplate(flyway.getConfiguration().getDataSource());
    // V50 skips any same-named column. Reject conflicts before allowing other DDL to run.
    if (!checkColumn(db) && Arrays.stream(flyway.info().applied()).anyMatch(m -> V50.equals(m.getVersion()))) {
        throw incompatible("MISSING", "V50 already applied but column missing or not visible");
    }
    flyway.migrate();
    if (!checkColumn(db)) {
        throw incompatible("MISSING", "column missing or not visible after migration");
    }
}
```

这里头有个地方，光看 `if` 容易看反。

比方说传进来的就是我那个 `VARCHAR`，`checkColumn(db)` 返回什么？

反正没给它返回 `false`。

```java
if (!rs.next()) return false;
```

一行都没查着，才走这个 `false`。这时候才去翻 `flyway.info().applied()`，看 V50 到底跑过没有。能往下走的，让它跑原来的 `flyway.migrate()`。跑完再查，缺了就得报错，没得商量。

查着了，长得不对？

```java
String type = rs.getString("COLUMN_TYPE").toLowerCase(Locale.ROOT);
String extra = rs.getString("EXTRA").toLowerCase(Locale.ROOT);
// DATA_TYPE ignores display width. COLUMN_TYPE also exposes the integer sign.
if (!"bigint".equalsIgnoreCase(rs.getString("DATA_TYPE"))) {
    throw incompatible("TYPE", "expected BIGINT, found " + type);
}
```

到这儿就抛了。以前有没有跑过 V50，都不用再问。

我实际让它查的是下面这几项。刻意没把 `bigint`、`YES` 这些条件塞到 `WHERE` 里。

```sql
SELECT DATA_TYPE, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA, GENERATION_EXPRESSION
FROM information_schema.columns
WHERE table_schema = DATABASE()
  AND table_name = 'tb_seckill_reservation' AND column_name = 'instance_id'
```

要不然我在外头又只能看见个 0。

```text
[TYPE] expected BIGINT, found varchar(64)
```

你看，问它是不是 `bigint`，我看的是 `DATA_TYPE`。轮到报错，换成了 `COLUMN_TYPE`。要不然，括号里那个 64 又让我给吃了。

最后我认的是有符号 `BIGINT`，可以空，插入时省掉这列就得是 SQL 的 `NULL`。得能给它赋值，用星号也读得着。生成表达式、默认值和 `EXTRA` 都要看，有别的没认出来的附加属性，也先不放。

至于它排第几，我没管。

我全新建的那张表里，它跟在 `order_id` 后面，排第 8。提前给它加好一列合规的，在最后，排第 14。我留在里面的 `9223372036854775807` 和 `7581980508649684995` 都好好的。总不能为了给它调个座，再去动人家的表吧。

## 修完了，我怎么又看见 PASS 了？

先回到那个留着两个字符串的库。

| 同一个实验，各起一套新库 | 原来的启动流程 | 加完检查 |
| --- | --- | --- |
| 起跑位置 | V49 | V49 |
| 初始化 | STARTED | 拒绝，`[TYPE]` |
| 再查最新迁移版本 | V53 | V49 |
| 第一条 | `000129` | `000129` |
| 第二条 | `legacy-α-42` | `legacy-α-42` |

我一开始看这俩值都没变，还得提醒自己多看一行。

**修之前，值也没变。**

差在头顶上那四个版本。

九组放一块儿看看。有两组都是 `INT`，你看它俩停在哪儿。

| 我在哪儿动的手 | 原来初始化完 | 加完检查，停在哪儿 | 报的什么 |
| --- | --- | --- | --- |
| V49，先加 `INT` | V53 | V49 | TYPE |
| V49，先加 `VARCHAR(64)` | V53 | V49 | TYPE |
| V49，不许空 | V53 | V49 | NULLABLE |
| V49，无符号 | V53 | V49 | SIGNED |
| V49，默认 17 | V53 | V49 | DEFAULT |
| V49，拿模板号加 1 | V53 | V49 | GENERATED |
| V49，设成不可见 | V53 | V49 | INVISIBLE |
| V53，改成 `INT` | V53 | V53 | TYPE |
| V53，改名 | V53 | V53 | MISSING |

最后一行，你拿迁移历史对账，改前改后都是 53。拿表结构对账，改完程序它也还是叫 `previous_instance_id`。

来，咱俩再读一遍开头那几行。

这回把修之前、修之后两轮 `r12_lost` 的输出按测试里那几个 `phase` 排到一块儿。中间的异常我就摘个原因。

| 什么时候 | 原来 | 加完检查 |
| --- | --- | --- |
| `drift-validate`，改完列名，先调一次 `validate()` | PASS | PASS |
| `boot`，让 Spring Boot 做初始化 | STARTED | `flywayInitializer` 报 `[MISSING]` |
| `validate`，读完库，最后再调一次 `validate()` | PASS | PASS |

**我修了半天，前后两轮，四个 PASS 一个也没少。**

可开头那个 `null` 呢？

```java
assertThat(failure).as("Boot must reject "+shape).isNotNull()
        .hasStackTraceContaining("tb_seckill_reservation.instance_id")
        .hasStackTraceContaining("["+shape.rejection+"]");
assertThat(after).isEqualTo(before);
```

这回终于有东西给我断言了。

我还得看它为什么起不来。要是我把数据库名字打错了，给我报个 `Unknown database`，拿这个异常往 `isNotNull()` 上头一放，也能过啊。

真有一条单独测这个的，用的是个没建过的库。拿到 MySQL 1049，SQLState `42000`。那一条归那一条，不能替上头九条交作业。

最后那个 `after` 跟 `before` 里装的啥？

```java
record Snapshot(String ddl, List<Map<String,String>> columns, List<Map<String,String>> history,
                List<Map<String,String>> rows, List<Map<String,String>> instanceKey) {}
```

`SHOW CREATE TABLE`、每一列的元数据、整份迁移历史、预约表里逐行逐列的值，顺带连券实例的主键也看了。前后各读一次。前面那串老长的列名就用在这儿。

检查跑完，这九个库里哪个都没让我给「修好」。我只管让这版应用别带着它往下跑。

## 那这个类我要是忘了让 Spring 扫呢？

前面的测试，我自己就写了个 `@ComponentScan`，去 `com.coupon` 下头找实现了 `FlywayMigrationStrategy` 的类。配上 Flyway 的自动配置，把数据库初始化这一小段跑起来。

我要是再给你拍张这十五条都绿了的图，你问我，平时那个 `java -jar` 也能走进来吗？

得，还是把包打出来吧。

这回是另一套环境。MySQL 里零张表，Redis 里零个 key，RabbitMQ 里还没有队列。用测试配置、本地模拟支付，真从 `CouponApplication` 起。

第一回。

```text
12:42:51.320  Successfully applied 53 migrations to schema `r12_boot`, now at version v53
12:42:54.351  Started CouponApplication in 13.344 seconds (process running for 13.885)
```

等它起来，我把它停了。确认预约表里一行数据也没有。这回没改名字，我在这个实验库里把列改窄了。

```sql
ALTER TABLE tb_seckill_reservation MODIFY COLUMN instance_id INT NULL DEFAULT NULL;
```

还拿刚才那个 JAR，起第二回。

```text
12:42:59.835  Application run failed
```

顺着 `Caused by` 一层一层往下翻，中间还翻出个 `usersMapper`。

怎么又有你？上篇没写够啊（笑）。

再往下，`flywayInitializer`。最后翻到这句。

```text
Caused by: java.lang.IllegalStateException: Incompatible tb_seckill_reservation.instance_id [TYPE] expected BIGINT, found int
```

| 第几回 | Java 进程 | 起来了吗 | 退出码 |
| --- | ---: | --- | ---: |
| 第一回 | 51266 | 起来了，我让它停的 | 143 |
| 第二回 | 51342 | 没起来，自己退的 | 1 |

头一回那个 143，128 加 15。15 是 `SIGTERM`。我那段 Python 一看见 `Started CouponApplication`，就调了 `app.terminate()`。这回是我自己喊它停的。

第二回那个 1，我可没帮忙。

我好好测个启动，两回退出码里连个 0 都找不到。

这条启动实验，我给过了。

## 这次实际测到了哪儿

12 月 14 号那批是 R12 当时的记录。修之前是 `400603c`，修完是 `0ef3800`。我回头看了一下这次提交，就加了两个文件。

```text
ReservationSchemaMigrationStrategy.java
ReservationSchemaIT.java
```

原来那堆 SQL，V1 到 V53，连同 `beforeEachMigrate.sql`，这次提交都没动。你要是单把当时的 V50 文件翻出来，里面那句 `SELECT 1` 还在。

| 当时跑的 | 结果 |
| --- | --- |
| 先在旧实现上跑 13 组结构 | 4 组正例过了，9 组该拦没拦，断言失败 |
| 加完检查，同样 13 组，再加缺库、只看得见历史表这两条 | 15/15 |
| 连上原来的迁移契约、MySQL 基线、支付交易归属和发券测试 | 一共 54/54 |
| 那次完整 `clean verify` | 460 + 205，665/665 |
| 换独立克隆再跑那组专项 | 54/54 |

你要是去翻修之前那次的 Maven 结果，还有两条读源码和 SQL 文件的老测试也在。加上那两条，合起来是 6 条过，9 条挂。它俩没连 MySQL。

写这篇文章，我另外跑了小表 `demo` 那几组。改注释、改列名、查 101，都是这回跑的。没把当时的 665 条搬出来再跑一遍。

顺便给我这点检查划个圈。

- 要走项目默认的 Spring Boot Flyway 初始化流程，Flyway 跟业务得指着同一个库。要是另配了 `spring.flyway.schemas`，还得核对 `DATABASE()` 返回的库名跟 Flyway 实际迁移的目标对不对得上。你自己拿个 Flyway 调用 `migrate()`，或者直接执行 SQL，我这个 Spring Bean 可不会从旁边跳出来拦你。
- 启动时看的是预约表这一列。等我查完了，你再把它改了，我这儿没安排人坐那儿一直看着。就算列全对了，里面填的券到底归谁，也得拿业务记录另外核。
- 这些 V49、V53 的花样，全是我在隔离库里自己摆的。Baseline V2 还是只认全新初始化。真给我个来路不清的旧库，我不会为了试试能不能起来，就把应用连上去跑一遍迁移。

## 面试的时候要是问到这个

> 我把已经迁移到 V53 的预约表改了列名，Flyway 还能通过校验。后来还发现，同一份 V50，遇到已有同名列会直接跳过加列，连 VARCHAR 都能一路留到 V53。迁移历史和脚本能对上，业务要读写的列还得单独验。我在 Spring Boot 的迁移入口前后查实际列元数据。已有冲突就提前拒绝，缺列要区分 V50 还没跑和已经跑过，迁移后再验一次。回归时既检查启动失败的具体原因，也对比失败前后的表结构、迁移历史和业务行，最后用同一个 JAR 做了两次真实启动。

## 收束

我想了半天，那句让我删了的注释，还真有个特别合适的地方放。

`r12_text` 里头，轮到 V50 出场。

```text
50 - add instance id to tb seckill reservation
```

它低头看了一眼。

有人叫 `instance_id` 了。

```sql
-- 我什么也没改
SELECT 1
```

你看，这回放在这儿，倒是句大实话。

我都想回去把这行注释补到 V50 里了。

……

**哎，那我就改了。**

---

还有一回，我想知道一件事儿干过没有，也去 MySQL 里找了个字段。

这回字段名、类型、值，我都查着了。连小数点后头六位都有。

```text
command_dispatch_started_at
2026-12-02 06:25:39.419166
```

我那个处理退款的 Agent，要把一件事儿交给外头去办。上面这个时间已经提交进库了。我在隔离实验里让那个 Java 进程退出了。

我专门给实验里的 Handler 留了张表，每接一回，往里插一条回执。

进程退出以后，我去数了数。

```text
calls=0
```

那我把进程拉起来，让它再调一次？
