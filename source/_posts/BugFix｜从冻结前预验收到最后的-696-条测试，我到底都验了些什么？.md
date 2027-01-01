---
title: BugFix｜从冻结前预验收到最后的 696 条测试，我到底都验了些什么？
date: 2027-01-01 10:10:33
categories:
  - [BugFix]
  - [技术手记]
tags:
  - CouponFlow
  - Agent Runtime
  - 集成测试
  - Spring Boot
  - Agent Eval
---

## TL;DR

- 头一回把 533 条 Java 测试全跑绿的时候，我那个报一次错库存就多一份的 Bug，还没开始修。
- 最后多出来的 16 条里，光是看 Worker 到点儿能不能自己来上班，我就写了 4 条。它来了。问我要了两回活儿。我一份都没给它。
- 后来给了。一个案子，五份活儿，四份办完了，剩下一份，`TERMINAL_FAILED`。案子结了，我的验收脚本挂了。改完，再拿一笔来跑。哎，这回要是五份都办完了，脚本还得挂。

## 第 697 条？

{% post_link BugFix｜同一个提交，同一组-59-条测试，怎么跑着跑着就全绿了？ 上一篇 %}末尾欠了大家两件事儿。

一秒钟怎么写。

还有，怎么就从 680 条变成 696 条了。

我把最后那天的验收记录翻出来，打算先把多出来那 16 条挨个儿数一遍。

先翻着这么一条。

```text
  File ".../agent.py", line 120, in resolve
    assert all(x[2]=='DONE' and x[4]<=x[5] for x in y['resume_work'])
           ~~~^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
AssertionError
```

……

我都写了十一篇了，到收官了给我翻出个红的来。

往上翻。刚才干吗去了？

```text
POST  /api/agent/v1/cases/2/close    403
POST  /api/agent/v1/cases/2/close    200
GET   /api/agent/v1/cases/2          200
```

我把请求和返回码拎出来排了一下。头一个人没权限结案，换个人，给结了。再查，2 号案子，`RESOLVED`。

查完案子，又连进 MySQL，把这个案子底下，派给 Worker 的活儿都捞了出来。

| Work | 派去干吗 | 办完了没 |
| ---: | --- | --- |
| 6 | ADVANCE_CASE | DONE |
| 7 | ADVANCE_CASE | DONE |
| 8 | DISPATCH_MERCHANT_REQUEST | DONE |
| 9 | ADVANCE_CASE | DONE |
| 10 | EXECUTE_RESOLUTION | TERMINAL_FAILED |

啊，那好办。

```python
x[2] == 'DONE' or x[2] == 'TERMINAL_FAILED'
```

加个 `or` 不就过了嘛。

先说好啊，这句我刚写的。那天没这么改。

倒也用不着到那天。

**我在自己以前写的另一条断言里，找着过这么个 `||`。**

还真给我过了。那回过得可太不像话了，咱们一会儿看。

---

先把数对上。这个 `agent.py` 是我拿来验收整个应用的，站在外头发 HTTP 请求，等里边有人把活儿干了，再去查库。

696 条是 Maven 跑出来的 Java 测试。上面这句 Python，翻遍那 696 条也找不着。

倒是那个 `TERMINAL_FAILED`，我在里边找着了。

那条测试是绿的。

## 我头一回说差不多了的时候

去年 11 月 27 号。

哎，写到这儿，终于能用上「去年」了（笑）。

我有个自己写的券系统，叫 CouponFlow。秒杀、下单、支付、发券、退款。后来又给它写了个 Agent，帮我查退款出了岔子的单子。能查本地核销，能找商家要证据，自己拿不准的，还能交给人审。

我想接下来给这个 Agent 出点题，看看它办事儿办得怎么样。

出题以前，总得先把要考的这一版给定下来吧。回头同一道题做两遍，连底下跑的是哪份代码都说不清楚，那我给谁打分去。

于是有了那份《Baseline V2 冻结前预验收》。

翻到前头那张表，P0 一项，P1 九项，P2 两项。一共十二项。

嚯，正好。一篇写一项。

……要真排得这么齐就好了。光是第一篇，里面那个 Bug，这张表上就没有。

当时在哪个提交上验的？

```text
master    63a4974
```

行，那我把它检出来……

等一下。这个提交后头，还得带上当时我工作区里的东西。

| 当时这台电脑上 | 路径数 |
| --- | ---: |
| 改了，还没暂存 | 29 |
| 新加的，暂存完了，又改了 | 3 |
| Git 还没跟踪 | 47 |

光最后那 47 个里，就有后面要跑的数据库迁移。

```text
V49
V50
```

哎，{% post_link BugFix｜我把-instance_id-改了个名字，Flyway-怎么还给我报了个-PASS？ 第八篇 %}里我把 `instance_id` 改了个名字，想试试 Flyway 能不能看出来。

照我刚才那个检法，我得先问问它，你打算在哪一版给我加上这个 `instance_id`？

所以这次整改，排在前头的两件事儿，一件是把当时工作区里要验的东西一件件对出来，另起一份能从 Git 里完整拿回来的候选。后面那份 `f0d156a`，才是我拿来改 Bug 的起点。

还有一件，先让测试跑起来。

## 我还以为差 13 条

```bash
mvn -o -B verify
```

前半截，Surefire，107 个类，456 条，过了 456 条。

后半截，Failsafe，13 个 Error。

退出码 1。

我那会儿要是给自己记一笔「456/469」，后面还挺不好算。

第一个挂的是 `SeckillCreateOrderRabbitTopologyIT`。我想让它看看 RabbitMQ 那几个交换机、队列、绑定关系对不对。Testcontainers 连 Docker 的 Unix socket 都没找着。

后面好几位连找都没再找。前面这位替大家找过了。

哎，我开的那个 Docker Desktop 还跟我说它已经在跑了。

13 个集成测试类，**挂在了各自准备开考的时候。**

后来单独起了个本地 Redis，把其中能单拿出来跑的 3 个类验了，10 条都过了。还有 10 个类，67 条。

到 11 月 30 号，换到给这次验收备的新环境，MySQL 8.0.46、Redis 7.2.13、RabbitMQ 4.2.5 都起得来了。那 13 个类一道跑，77 条。

```text
456 + 77 = 533
```

刚才那个 10 就别再给我加了啊。

我去翻 R03 那份报告。R 后面跟的数字，是这轮整改给每件事儿编的号。

```text
533/533
```

再往下，表格最后一行。

```text
正式冻结    NOT READY
```

我还挺好奇，这 533 条都过了，{% post_link BugFix｜Redis-Lua-明明是原子执行的，为什么我的库存越回补越多？ 我那个越补越多的库存 %}，退完第一回，该剩几份？

## 我等着看一个 9

这个数我得稍微解释一下。

11 月 27 号，在那套 Java 测试外头，我还拿原来的回补 Lua 单独试了一下。拿一笔已经扣掉一份库存的预约，把用户配额弄成个没法拿来算术的值。

再让它给我退。

| | 库存 | 待对账的记录 | 回补完成标记 |
| --- | ---: | --- | --- |
| 退以前 | 9 | 在 | 没有 |
| 报了个错 | 10 | 在 | 没有 |
| 又报了个错 | 11 | 在 | 没有 |

这张表，Redis 8.10.2。

等 533 条跑完，轮到 R01，在我要冻的那套 Redis 7.2.13 上，给老代码加上新测试。头一回报完错，去查库存。

我等它给我个 9。

它给了我个 10。

然后呢？

然后这条测试就挂了啊。

哈哈哈哈哈，写测试的时候可没想起来，**我还有个 11 想看。**

所以 7.2.13 上原版第二回报完错究竟读到几，那格到最后都没给它填。后来接受了这一格证据缺着。改完的，两回异常下来都是 9，配额改对了，退到 10，再来还是 10。这几步在目标版本上都走了。

至于 11 月 30 号那一轮 533 条，碰着这种坏配额，头一回报完错，库存还该不该是 9？

轮到我给它加上这道题，已经是**下一轮**的事儿了。

## 我去把那 533 条找回来

写上一篇的时候吃了个亏。

两张成绩单，都是 41 条，拿名字一对，只有 32 条是两边都有的。

这回我学乖了。我把从 R03 到最后打 Tag，中间能接起来的 14 份全量报告翻出来。一轮挑一份过了的，挨着对。前头跑挂了的先放旁边，后面还得找它们。

两套报告目录，`surefire-reports`、`failsafe-reports`。一份 XML 里找到 `testcase`，取这么几个东西。把我翻报告那段 Python 摘几行。

```python
for tc in E.parse(xml).iter('testcase'):
    identity = name, tc.get('classname'), tc.get('name')
    assert identity not in ids, identity
    ids[identity] = next((e.tag for e in tc if e.tag in ('failure', 'error', 'skipped')), 'ok')
```

`name` 是前头那两个目录名取横杠左边的部分。方法名后头要是还挂着个 `[1]`、`[2]`，也都给我留着。每轮收好一份，取这本字典的键。

拿上一份减下一份。念到名却没跟过来的，几个？

```text
R03 减 R01    0
R01 减 R07    0
R07 减 R04    0
```

……

好消息，往后减了 13 回，都是 0。

那就掉过来减。拿这回的名单，划掉上一回已经叫过的名字。

| 哪一轮 | 这回多问了点儿什么 | 多了几条 | 一共 |
| --- | --- | ---: | ---: |
| R03 | 头一份跑全的 | — | 533 |
| R01 | Lua 报了错，再来退一遍 | 21 | 554 |
| R07 | 派发标记写完，进程没了，还能再调吗 | 6 | 560 |
| R04 | {% post_link BugFix｜租约都过期了，老-Worker-怎么还能回来替新-Worker-交差？ 老 Worker 领过的活儿 %}，还能交差吗 | 15 | 575 |
| R05 | 商家的回话，怎么比我记下任务号还早 | 12 | 587 |
| R09 | 一个人点了同意，另一个人说超时了 | 12 | 599 |
| R06 | 同意和结案，谁能点 | 6 | 605 |
| R08 | 毒消息进了死信队列，拿哪个预约 ID 去退 | 9 | 614 |
| R13 | 那以前已经撞了号的呢 | 4 | 618 |
| R10 | {% post_link BugFix｜我给支付回调做了幂等，为什么同一笔交易还能给两个人发券？ 凭同一笔交易 %}，能不能领走两张券 | 21 | 639 |
| R11 | {% post_link BugFix｜我的对账任务查了-1000-条，怎么还没轮到第-201-条？ 第 201 条 %}，今天轮得着你吗 | 11 | 650 |
| R12 | Flyway 点了头，列还在吗 | 15 | 665 |
| F01、F02 | 这活儿到点儿了没，你问谁几点了 | 15 | 680 |
| 最终验收 | 上篇欠的那 16 条 | 16 | 696 |

没把 R02 漏了。给我收拾出那份能还原的代码，就是它干的。R13 倒是中途冒出来的，预验收那会儿，我还不知道 Redis 能给我把两个预约号存成同一个。

最早的 533 条，一个名字都没少。往后多了 163 条，Surefire 加了 10 条，Failsafe 加了 153 条。

这句话后头那个「名字」，可千万别给我省了。

给大家看一个从头到尾没改过名儿的。

## 出了个空指针。好，过

```java
approvalAndDeadlineRaceShouldCommitOnlyOneTerminalPath()
```

我那个 Agent 查到一半，想请人点个头。人一直不点呢，我给审批留了个截止时间，过了点儿，就不能拿这份审批接着往下办了。

我找两个人来。

甲，点同意。

乙，扫到期的审批，过期了就给我转人工。

等我一声令下，一起跑。

我还给甲使了个绊子。俩人都没起跑呢，先去把库里的截止时间拨到了一秒钟以前。按这道题的出法，甲不管跑多快，也批不下来。

这是 R09 改以前，甲那头 `try` 底下的几行。

```java
} catch (RuntimeException conflict) {
    return conflict;
}
```

我特意给这个异常取了个名字。

冲突。

接下来等俩人都回来。

```java
Object approvalResult = approval.get();
assertThat(timeout.get() || approvalResult instanceof ReviewSubmissionResult
        || approvalResult instanceof ReviewConflictException).isTrue();
```

再往下也查了。案子确实转人工了，原因确实是审批超时，没批下来，该记的流水记了一条。

还少查什么呀？

咱给甲换个绊子。

把测试里那句调用审批的代码，换成抛一个 `NullPointerException`。乙别动，该去库里办超时还去办。

甲回来了。手里拿了个空指针。

乙说我给办完了，`true`。

```java
assertThat(true || ...
```

……

那你还管甲手里拿着什么呢。

我管它叫 `conflict`，它就真是个审批冲突了？（笑）

这回可真跑了。拿了两个独立副本，给新旧测试使了同一个绊子。

| 审批那一头都给它扔个空指针 | 老测试 | 改完的测试 |
| --- | --- | --- |
| Maven 退出码 | 0 | 1 |

改完的这份，乙还是 `true`。甲那个空指针，在 XML 里找着了。

拿下来这点捣乱的代码，正常跑。两边各自等，有上限。审批这边，过了期、已经轮不到这份审批了、截止时间冲突，得对得上我给这道题列出来的几种结果。超时那边要是没办着，还得回头看，审批那边是不是已经给它办过期了。底下那几张表也照查。

这回没动生产代码。

你说我光拿个名单，能看出来同一个方法从前还批准过一个空指针吗？

---

再看看开头，给我一个 `DONE` 也行，给我一个 `TERMINAL_FAILED` 也行。

这么一改，10 号是过了。

要是 8 号，派去联系商家的那位，压根儿就没联系上，也给我来一个 `TERMINAL_FAILED` 呢？

我刚才给它改的这一行，照过。

先欠着。咱还没弄明白，10 号到底该拿哪个回来。

## 还有 16 条呢

到 680 条那个提交，`d39617e`，整套 `clean verify` 连着过了三回。

后面进了最终验收，换了我下面要说的那批初始化数据，到了 `d011292`，打包，起应用。

我这个人啊，还挺会给自己出题。

就问了它一个问题。

我不叫你，你自己会来吗？

```text
Encountered invalid @Scheduled method 'poll': Invalid fixedDelayString value "1s" - cannot parse into long
```

这就是上篇最后那句。整包起应用，打开 Agent V1，轮询间隔用默认值。Spring Boot 3.2.4，Spring Framework 6.1.5。还没等到头一回轮询，启动就失败了，进程退出码 1。

等一下。这一秒钟，我上篇还真拿它算过一道除法啊。

```java
var lead = properties.getWorkerPollDelay().dividedBy(4);
```

四分之一秒都给我算出来了，你现在跟我说你不知道一秒钟是多久？

我回去翻了下当时的 `RefundOpsAgentV1IT`。

跑这个集成测试，起不起 Spring？

起。

开没开 Agent V1？

开了。

那我在测试里调的那个 `poll` 是个假的？

我都让它去 MySQL 里领活儿了。

再往上翻翻，看看起的是谁。

```java
@SpringBootTest(
        classes = RefundOpsAgentV1IT.TestApplication.class,
        webEnvironment = SpringBootTest.WebEnvironment.NONE,
        // 后面的配置先省了
```

顺着这个 `TestApplication` 往下找，就在这一个文件里。还特意扫了 `com.coupon.agent.v1`。

再打开我平常起整个应用的 `CouponApplication`，找一句那边没有的。

```java
@EnableScheduling
```

哎。

前头我拿配置对象，取出来的已经是个 `Duration`，尽管拿去除。这个测试里，我人还挺好，连到时候该谁去叫 `poll`，我都给人家包办了。

```java
worker.poll();
worker.poll();
```

到应用真要把这件事交给 Spring 去定时办了，得把这里头这串字也拿去读一遍。

```java
@Scheduled(fixedDelayString = "${coupon.agent.v1.worker-poll-delay:1s}")
```

同一个 `1s`，走到这儿，挂了。

## 我这一个 1，怎么还得改两回

我先把配置文件点开。

```yaml
worker-poll-delay: ${COUPON_AGENT_V1_WORKER_POLL_DELAY:1s}
```

这儿有一个。

你说我把上面 Java 里那个 `1s` 改了，留着这个。应用把这份 YAML 读进来，没另外给环境变量，这一项有值吗？

有。`1s`。

那你写在注解里，等着它没值的时候顶上去的那个，轮得着你吗？

掉过来，只改 YAML 呢？

我特意给它拿掉这一项，看看谁出来顶。

| `AgentSchedulingStartupTest` | 改以前 | `7818bde` |
| --- | --- | --- |
| 关掉 Agent V1 | 过 | 过 |
| 打开，用项目里那份 YAML 的默认值 | 启动报错 | 过 |
| 打开，这个配置项整个儿没有 | 启动报错 | 过 |
| 打开，明着给它个 `PT1S` | 过 | 过 |

两处都写成 `PT1S`。一秒钟。还是这回 `poll` 跑完了，隔一秒钟，再来。Spring 也没换。

等一下。

您刚才说，`1s` 怎么了来着？

```text
cannot parse into long
```

`1s`，俩字符里头好歹还有一个数。

我又往前头添了个 `P`、添了个 `T`，怎么反倒能给我转成整数了？

我去翻了翻 [Spring 6.1.5 里读这串字的地方](https://github.com/spring-projects/spring-framework/blob/v6.1.5/spring-context/src/main/java/org/springframework/scheduling/annotation/ScheduledAnnotationBeanPostProcessor.java#L560-L573)。

```java
if (isDurationString(value)) {
    return Duration.parse(value);
}
return toDuration(Long.parseLong(value), timeUnit);
```

再点进 `isDurationString`。至少得有两个字符，头两个里头有个 `P` 就行。小写的也认。

`1s`，找不着。往下走，`Long.parseLong("1s")`。

`PT1S`，头一个字母就是。进了 `Duration.parse`，直接 `return` 了。

……

**合着我费了半天劲儿，终于让它没走到 `long` 那一行。**

那您报错的时候倒是提一嘴，您还认识别的写法啊（笑）。

这 4 条我还挺喜欢的。

看我怎么叫它来上班的。

```java
var observed = new CountDownLatch(2);
var mapper = mock(AgentResumeWorkMapper.class);
when(mapper.listDue(20)).thenAnswer(call -> {
    observed.countDown();
    return List.of();
});
```

……没叫。

我就坐在人家来领活儿的窗口里。来问一回，给它减个 1。

还得看看它找 Spring 报到的时候，是怎么填的。

```java
assertThat(task).isInstanceOf(FixedDelayTask.class);
assertThat(((FixedDelayTask) task).getIntervalDuration()).isEqualTo(Duration.ofSeconds(1));
```

开着的那三种，注册的任务得只有一个。再顺着里面的 `Runnable` 找过去，得是这个 Worker 上的 `poll`。应用起来，限 5 秒，等它自己来问两回。关着的那个，连 Worker 都不该有。

好。来了两回。

一共干了几份活儿？

**0。**

我自己写的 `return List.of()` 嘛。

这 4 条里，Spring 的调度是真的，领活儿那个 Mapper 是我找人演的。刚才那 680 条里，真让它去 MySQL 领活儿的也有，连老员工领了活儿，过了期，又回来交差都试过。

能不能让他俩上同一天的班？

## 那得先给我找个什么都没有的库

还真在「什么都没有」这儿停过一回。

按我的打算，给我个空库，我把应用一起，Flyway 从 V1 跑到 V53，接着就能往里头放测试要用的东西。

怎么我一篇博客还没写，里边先有了 4 篇？

往前翻，V2。

还带了 10 条店铺分类、14 家店。以前做练习留下来的演示数据，文章哪儿来的，图片哪儿来的，我没核清楚。

那我反正是个新库，跑完以后给它删了呗。

……我刚才要验的不就是，**从一个空库起，到我把第一笔测试数据塞进去以前，里边都进过什么吗？**

最后给 Baseline V2 单独开了这么一回例外。保留角色、权限和绑定，店铺和分类用自己编的测试数据，那 4 篇没带进来。改在了初始化的 `V2__seed_data.sql` 里。

所以第八篇里讲 Flyway 校验值，我这儿还有一笔账要认。

```text
-1923086186  →  -1335246772
```

这次真改了。V1、V3 到 V53 和迁移回调都没改。原先跑过旧 V2 的库，不在这次能用的范围里。没找个老库给它 `repair` 一下接着用。

最后那天，把 MySQL、Redis、RabbitMQ 都另起一份。先进去看，库里没表，Redis 里没键，Broker 上还没咱们的队列。

拿完整的 JAR，先单独 `java -jar` 起一回。默认迁移和第八篇最后那道查实际列结构的关也得过。再去查，有行的表给我列出来。

| 表 | 多少行 |
| --- | ---: |
| flyway_schema_history | 53 |
| tb_role | 3 |
| tb_permission | 9 |
| tb_role_permission | 18 |
| tb_shop_type | 10 |
| tb_shop | 14 |

没了。

我最喜欢这张表的地方，是这里头没有 `tb_users`。

表建了啊。里头一个人都没有。

要是我把平常自己用的那个有现成账号的库搬过来，直接找个用户登进去，后面还挺难给我撞出{% post_link BugFix｜第一个用户注册成功，第二个直接-500 第二个人一注册就 500 %}那件事儿。

## 剩下的 12 条，我怎么一条都没写到 Agent 上

本来想把应用起起来，找个人给 Agent 点个同意。

得先登进去吧。

去验管理员登录。有个合成的管理员账号，密码没对上，居然也给我签出了有效的管理员令牌。

……停。

我回去翻密码没对上那个分支。

记失败次数，看看要不要锁账号。该忙活的还挺多。

有件事儿倒是没保证。

**别让他登进去。**

这是隔离环境里验出来的。密码不对，记完这回失败，就得明确拒绝登录。还得回去查库，别我这头一抛异常，事务一回滚，连刚才那一次都白记了。

再看锁了还能不能登，几个人一块儿输错怎么算。4 条，`AdminLoginFailureIT`。

再去给普通用户下一单。等它自然到期，看看能不能自己关。

{% post_link BugFix｜RabbitMQ-延迟消息到期了，订单为什么却关不掉？ 第六篇 %}那 6 条消息，Listener 都收着了。查支付结果的替身，一回都没叫着。头一趟发的正文和重试发的，连时间都没说成一种写法。把头一趟也换成消费者这边能读的那套 Jackson，精确到毫秒，把那几个长 ID 也一起带着往返。2 条，`OrderTimeoutWireTest`。

再换个普通用户。

……登不进去了。

`UserRegistrationIT`，6 条。你去数方法，只有 5 个。其中有一个，我把已经有 `READ`、已经有 `WRITE` 分开给了它两回。

加起来刚好。

```text
4 + 4 + 2 + 6 = 16
```

我这会儿回头看，出门的时候说我去验一下 Agent。

半路上修了登录，修了关单，修了注册。

有一个地方还挺委屈的。

上面写着给超时消息加了 2 条。光把那天的 RabbitMQ 起起来，等 6 笔订单到点儿，再等它自己重试，停应用，起应用，去查单，去对库存……

那一大堆事儿，这个 2 里头，一件都没算。

## 我翻着两张单子，一张说成功了，一张说没成

还记得第六篇里尾号 `9426` 那笔订单吗？修完以后跑的那 6 笔里，就有它。底下翻 12 月 16 号的日志，时间都用 UTC。

给它发了条到点儿去关单的消息，等消息到了，订单早就 `PAID` 了。跳过。

那我还守着它干吗？

这笔还兼了个差事，帮我验支付补偿。

往前倒一倒。超时消息还没到，处理支付通知的时候，我特意挑在券实例已经插进去，预约还没跟这张券对上的地方，给它弄了一回故障。

重启。等后台支付补偿自己跑。`06:31:00` 那轮，补偿任务从 `PENDING` 走到了 `SUCCESS`，预约 `ISSUED`。我拿券实例 ID 一对，尾号 `9432`，还是前头已经发出来的那一张。

那我现在再去查当时收到的那条支付通知。

```text
FAILED
```

到 `06:35:36`，查着还是它。

第五篇里我管接支付通知的那张 `tb_pay_notify_record` 叫 Inbox。刚才那个 `FAILED`，从这儿查的。

等一下。刚才建单的 RabbitMQ 消息，我是不是也给人家备了张 Inbox？

`tb_seckill_message_inbox`。我把 `06:35:36` 那份读数再打开，往下翻了翻。

6 条。

6 条全是 `SUCCESS`。

好家伙。我这要是查错一张表，成功得还挺彻底。

那 `9426` 收到的那条支付通知呢？

把原通知合法地重送了一遍。`06:35:37` 再查，这一条才是 `SUCCESS`。

那批实验里还有一笔，查来查去，支付结果还是 `UNKNOWN`。重试用完，该转人工转人工，库存还占着，死信队列里还有 1 条。

这些是第六篇修完，用新生成的消息，在隔离环境里接着跑的。渠道是本地替身，Broker 和等它到点儿的那一段都是真的。最早连时间都没读出来的那 6 条，原来的失败记录还在。没翻出来改改正文，再给人家算一回通过。

等最后注册也改完了，跑那 696 条的时候，我也没把这 6 笔从头到尾陪着又等一遍。

---

刚才我拿补偿任务那儿的一个 `SUCCESS`，差点就顺便把支付通知那一格给填了。

再看开头。

```text
Case 2    RESOLVED
Work 10   ?
```

我怎么又顺手给人家填了个 `DONE` 呢。

## 给它五份活儿

总算轮到 Agent 了。

先说一下我这回站在哪儿看。

刚才拿 JAR 直接起来的那回，看它自己能不能起来，连到哪儿，迁完库长什么样。底下跑业务，拿同一份包，用 `PropertiesLauncher` 多带了一份我放在外头的测试代码。

支付渠道、模型、商家，最后办事儿的 Handler，都请的本地替身。问到哪一步，该给我个什么回答，事先说好了。比如替模型拿主意的那位，把查核销、联系商家、请求人工复核排成一排，从这一步允许它干的事里挑排在最前头的那个。

HTTP 进去得真过登录和权限，调度用应用自己那套，MyBatis、事务、MySQL、Redis、RabbitMQ 也都用真的。一个应用，一个干活儿的 Worker。没从测试里伸只手进去点一下 `poll`。

我先给刚注册的普通用户买了张券。预扣，建单，预支付，给它送本地支付成功通知，再送一遍。查到一张有效券，预约是 `ISSUED`，支付是 `PAY_SUCCESS`，库存 9，配额占了 1 份。

然后拿这个人，给 Agent 出道题。

「这人钱都退了，怎么券还用过了？」

刚才那张券这么快就给我用啦？

没有。**同一个人，另外一单。**

我翻了下当时给它准备这道题的 SQL。一共 4 句 `INSERT`。

```text
tb_voucher_order
tb_voucher_instance
tb_refund
tb_payment_risk_event
```

这 4 行给它凑了一笔合成的「退款成功、券已使用」的冲突。没给它插案子，没塞审批意见，也没给它填结论。

接下来替这个普通用户去建案。

```text
403
```

回去拿退款号查，一张案子都没多出来。

好。换管理员。等它自己往下办。

## 我上篇明明还提醒过大家

等到哪儿呢？

```python
await_state(k,'WAITING_EVIDENCE')
```

到了。要等商家给证据了。

那我来演商家。先去看看你找我的时候，我给你的任务号有没有记对。

```python
assert task=='task-'+caseNo
```

挂了。

……

我翻了翻昨天写的上一篇。那会儿为了给后面的测试准备个等商家回话的案子，我叫了两回 `poll`，案子到这儿就能拿去用了。

还专门提醒了一下大家，再往下，才轮到发请求的那一份 Work。

提醒得真好。

**12 月 16 号那天，我怎么没看一下我 12 月 31 号写的博客。**

头一趟，1 号案子，停在这个断言。我没把那会儿 `task` 到底取回个什么东西打出来。这儿就不替它往报错下面填个 `null` 了。

倒是后来接着办 1 号案子的时候，查着了这么几行。把当时轮询的记录也放过来。

| UTC | 1 号案子 |
| --- | --- |
| 07:43:50.424549 | 3 号 Work，负责给商家发请求，`available_at` |
| 07:43:50.825148 | 我看见 `WAITING_EVIDENCE` |
| 07:44:25.862701 | 3 号 Work，`started_at` |

这中间怎么隔了三十多秒？

头一回我的脚本都挂了，应用也给停了。底下那趟，起了应用，接着办的这个案子。

这三十多秒别拿去给 Worker 算工时啊。

那你倒是给我找一回中间没给你停过的。

有。稍微往后借一笔。3 号案子。

```text
07:46:14.119802    我查到了 WAITING_EVIDENCE
07:46:14.799942    13 号 Work 开始给商家发请求
```

拿计算器摁了一下。

```text
799942 - 119802 = 680140
```

微秒换成毫秒。

哎，又是个 680。

这回后头还带了个 `.140`（笑）。

我看见它在等商家回话，过了 680.140 毫秒，那个负责去问商家的人，才开始干活儿。

这是我查见的时刻，跟它开始干活儿的时刻，隔了这么久。没拿前头那个数当它刚进 `WAITING_EVIDENCE` 的时间。更没打算给头一回那句断言前头补个 `sleep(681)`。

那我这回到底要等什么？

我想核对人家给我的任务号呀。

```python
wait(lambda:task_id() not in ('','NULL'),15)
task=task_id()
assert task=='task-'+caseNo
```

去联系商家的那条 Action 上查 `provider_task_id`，最多等 15 秒。等它记下来了，再去跟约好的那个号对。

## 我等得了，商家也得等我吗？

这个问题把我给问住过。

商家那头拿到请求，给我编个号，譬如 `fixture-task-75101`。人家手脚快，证据都给我送回来了。

我这头呢，接请求成功的回话还没来得及记进库。

回调里拿这个号找我。上哪儿找去？

这段是再往前，12 月 9 号 R05 的实验。跟刚才 1 号、3 号案子分开看。

这回真让测试商家把请求收下，另记一张回执。先拦住我这头，别急着把受理结果记下来。商家的回调带着签名，先让它进。再把我放开。

| 做到哪一步 | 原来的收件记录 | 改完的收件记录 |
| --- | --- | --- |
| 回调先到了 | IGNORED | PENDING_MATCH |
| 我这头把任务号记好了 | IGNORED | ACCEPTED |
| 商家把刚才那份又送了一遍 | IGNORED | ACCEPTED |

我特别想让大家看最后一行。

商家再送一遍，两边我都跟人家说了一句。

```text
DUPLICATE
```

原来那份，头一回说不认识这个任务，第二回说这条消息我见过了。

听上去还都挺有道理。

那人家给你的证据呢？

0 条。

改完那头，往上看一行，**趁商家还没给我送第二遍的时候**，已经有 1 条生效的证据了，后头拿着它接着往下办的 Work 也有了 1 份。再送，都是 1。

所以最后验收那天，脚本可以等到看见任务号，再把我编好的那份证据发回去。我要验的那趟，头一回得是 `ACCEPTED`，第二回得是 `DUPLICATE`。

商家要是不肯等，前头另外有道题等着它呢。

## 这回连 MySQL 都不用查

回到 1 号案子。

任务号等着了，商家也回话了。递交审批，批了。往下跑到要转人工，脚本又挂了。

```text
FileExistsError: [Errno 17] File exists: '.../agent-861002/1-manual.json'
```

我就纳闷儿了。我连着起了两趟，为了怕后头的覆盖前头的，目录名都给它往上加了个 1。写文件用的 `'x'`，同名的碰都不让它碰。

我这个新目录里头，谁给我写过一份 `1-manual.json`？

我自己。

等到案子转人工，先把我一路查着的状态存下来。

```python
put(d/f'{k}-{status}.json',samples)
```

然后进库把案子、证据、审批、Work、Action 这些表里的东西都抄一份出来。当时给这份起的名，前头还没加 `db-`。

```text
1-MANUAL.json
1-manual.json
```

……

Mac 说，写过了。

行。这回我服。

前头那份留着。给后面抄表的加个 `db-`。再起，接着去给 1 号案子结了案。

我想，成了吧？来，拿一笔新的，从头到尾，别在中间停。

然后就有了大家在开头看见的 2 号案子。

写到这儿我突然想起来一件事儿。

1 号案子底下，最后去执行的那位呢？

我把刚才补了 `db-` 的两份都打开了。

```text
db-1-before-close.json    Work 5    EXECUTE_RESOLUTION    TERMINAL_FAILED
db-1-after-close.json     Work 5    EXECUTE_RESOLUTION    TERMINAL_FAILED
```

哎？

那我开头那句非得让人家全是 `DONE` 的断言，怎么还等得到 2 号？

我去翻了翻撞文件名那一趟和紧接着那一趟留下来的脚本。那句断言，俩文件里都有，连行号都一样，在 `resolve` 里，第 120 行。

头一份，走到这儿。

```python
y=snapshot(k,'manual')
```

第 107 行。就是刚才跟 Mac 争那俩文件名的时候。

再起，1 号已经等着人去结案了。我给它单写了几句。结案前抄一份，结完再抄一份，看看 Action 动没动，结案记录是不是有且只有一条。

那几句里，1 号叫什么呢？

```python
after=snapshot(priorCase,'after-close')
```

`priorCase`。

再往下，挨着的三行。

```python
k,n,no=create(tag)
hook(k,n,no,tag)
resolve(k)
```

等我再叫 `resolve` 的时候，`k` 已经是 2 了。

**1 号进了 `resolve` 那回，没走到第 120 行。**

**走到结案那回，压根儿没进 `resolve`。**

合着这句断言一直在那儿等着我呢（笑）。

## 这回它可没说给我办成了

把那张表的最后一行拿回来。

```text
10   EXECUTE_RESOLUTION   TERMINAL_FAILED
```

我去看了一下，给这份活儿干成这样的那位，到底跟人家说什么了。

```java
log("execution "+cmd.caseId());
```

底下有个专门拿来抛异常的开关，这一笔没开。接着往下。

```java
return new ResolutionHandlerResult(ResolutionHandlerResult.Status.HANDOFF_REQUIRED,"manual-review");
```

……我让人家这么说的。

到这儿，前面查过核销，问过商家，请人审过，管理员也点了同意。现在轮到最后办这件事的人了。我让这个替身跟它说，得交给人确认一下。

回到 `ResolutionExecutionService` 看接电话的这位。

```java
if (result.status() == ResolutionHandlerResult.Status.CONFIRMED) {
    return persistence.confirmed(caseId, dispatch.actionId(), result.resultReference());
}
return resultUnknown(caseId, dispatch.actionId(),
        "HANDLER_REQUIRES_MANUAL_CONFIRMATION");
```

没收到 `CONFIRMED`。往下找 `resultUnknown`。

```java
throw new ResolutionResultUnknownException(caseId, actionId, reason);
```

哎，`return` 底下给我搁了个 `throw`。

我拿着这个名字去搜应用日志。摘几截，同一笔的放一起。

```text
07:45:21.070648   execution 2
07:45:21.080      Agent V1 work stopped permanently workId=10 caseId=2
                  workType=EXECUTE_RESOLUTION
                  error=ResolutionResultUnknownException: HANDLER_REQUIRES_MANUAL_CONFIRMATION
```

`execution 2`，说的是 2 号案子啊。可别给我算两回。

顺着这个异常往上找爹，`IllegalStateException`。在 `AgentWorkerScheduler` 里，这一类会进 `isPermanent` 那个分支，接着 `stopPermanently`。不用把余下那几回重试机会全给我使完。

到 `AgentWorkTerminalFailureService.close`，进一个事务。摘两句，前一句是这份执行任务走的分支。

```java
resolutionPersistence.closeTerminalFailure(work.getCaseId(), error);
```

```java
if (workMapper.markTerminal(work.getId(), work.getAttemptCount() + 1, error, LocalDateTime.now(clock)) != 1) {
    throw new IllegalStateException("Claimed Agent work could not be marked TERMINAL_FAILED");
}
```

第一句进去，还得去看一眼，执行那条 Action 上，那个派发标记打过没有。

到这儿，{% post_link BugFix｜Agent-宕机了，明明一次都没调，为什么还不敢重试？ 第九篇 %}的老朋友来了。

| 2 号案子 | UTC |
| --- | --- |
| Work 10 开始办 | 07:45:21.053131 |
| Action 8 的 `command_dispatch_started_at` | 07:45:21.066103 |
| 测试里的 Handler 记了句 `execution 2` | 07:45:21.070648 |
| 流水里，`EXECUTING` 转 `MANUAL` | 07:45:21.077905 |
| Work 10 的 `finished_at` | 07:45:21.078687 |

第九篇里我把进程停在了半路上。那回最气人的一笔，我自己知道 Handler 一回都没进去，重启之后它也不肯再帮我调一遍。

这回进去了。还好好儿地回了我一句话。

可回的这句话，够我给它填个「办成了」吗？

我去翻第九篇那个提交 `a140a90`。在测试里有个 `assertUnknown(int expectedCalls)`。隔几行摘几句。

```java
assertThat(caseStatus).isEqualTo("MANUAL");
assertThat(action).isEqualTo("RESULT_UNKNOWN");
assertThat(recommendation).isEqualTo("HANDOFF_REQUIRED");
assertThat(work).isEqualTo("TERMINAL_FAILED");
```

好家伙。

**12 月 2 号，我在 Java 里摁着它的头，非要它给我写个 `TERMINAL_FAILED`。**

**正好两个礼拜，12 月 16 号，我跑到 Python 里问它，你怎么没写 `DONE`？**

## 那就把前后两份摊开

等一下。Java 里查的时候，案子还在 `MANUAL`。

Python 里查的时候，人都给你结完案了啊。万一人家结案的时候，顺手把底下那几份活儿也都给你办完了呢？

有道理。

正好，那天脚本是查完、存好，才跑到开头那句 `assert` 的。

```text
db-2-manual.json
db-2-resolved.json
```

哎，刚才补的 `db-`，派上用场了。

这两份里，我挑了 10 张表，写明白要哪几列，按 ID 排好。写这篇的时候，把两份里的 `rows` 拿出来，一份叫 `before`，一份叫 `after`。

```python
[k for k in before if before[k] != after[k]]
```

```text
['case', 'case_transition_audit', 'case_close_record']
```

就这仨。

| 我在看谁 | 人还没结案 | 人结完案 |
| --- | --- | --- |
| 案子 | MANUAL | RESOLVED |
| 最后一条流转记录 | HANDOFF_REQUIRED | HUMAN_CLOSE_CONFIRMED |
| 结案记录 | 没有 | 多了 1 条 |
| 8 号 Action | RESULT_UNKNOWN | RESULT_UNKNOWN |
| 10 号 Work | TERMINAL_FAILED | TERMINAL_FAILED |

10 号 Work 说，我领的这趟自动执行，到我这儿为止了。

8 号 Action 说，你要问办没办成，当时我没拿着能给你作准的回话。

后头来的人，拿了哪份材料，凭什么把这个案子关了，有地方单给他记。这一笔，结案依据是 `OFFLINE_SETTLEMENT_ATTESTED`，带上了 4 号证据。人工核实的材料也是这回实验里给的，没往外头退一分钱。

合着我叫了个人来接手。

等人家把活儿干了，我非得让前头那个没干成的，站起来说是他干的。

## 这句我后来是怎么改的

开头那个 `x`，头七列依次是 Work 的 ID、去干吗、状态、尝试次数、能领的时间、开始时间、结束时间。用命令行查回来的，次数也是个字符串。

给大家看那天最后用的。把长的那一行折了折。

```python
assert len(y['resume_work']) == 5
assert all(
    x[2] == ('TERMINAL_FAILED' if x[1] == 'EXECUTE_RESOLUTION' else 'DONE')
    and x[3] == '1'
    and x[4] <= x[5] <= x[6]
    for x in y['resume_work']
)
```

这就完了？

万一它领了五份，连一份 `EXECUTE_RESOLUTION` 都没有呢？

我现在看着 `all` 就想先问问它，里头装了什么（笑）。

```python
assert len([x for x in y['resume_work'] if x[1]=='EXECUTE_RESOLUTION'])==1
```

就这一道题，给它的 Handler 就是这么答的，五份里头必须有一份去执行，恰好这一份得停。剩下那四份，你给我停一份试试。

转人工的时候，还得查到一条有派发标记的 `RESULT_UNKNOWN`。建议得交给人，审批人、结案人都跟各自那条流水对上。再翻应用日志，看看我那个替身到底进去几回。

```python
assert log.read_text().count('execution '+str(k)+'\n')==1
```

行，换一笔。

## 这一秒钟，我终于等着了

3 号案子。就是刚才借了 680.140 毫秒的那笔。

我把 `started_at` 和 `finished_at` 抄出来。左边那一列是 Work ID，时间前面都是 `07:46:`。

| Work | 去干吗 | 开始 | 结束 | 状态 |
| ---: | --- | ---: | ---: | --- |
| 11 | ADVANCE_CASE | 12.636408 | 12.735208 | DONE |
| 12 | ADVANCE_CASE | 13.742572 | 13.791153 | DONE |
| 13 | DISPATCH_MERCHANT_REQUEST | 14.799942 | 14.819810 | DONE |
| 14 | ADVANCE_CASE | 15.828845 | 15.918559 | DONE |
| 15 | EXECUTE_RESOLUTION | 16.933204 | 16.973014 | TERMINAL_FAILED |

我头一眼就去减那个 `13.742572` 和 `12.735208`。

```text
1.007364 秒
```

好好儿的 `PT1S`，多出 7.364 毫秒。要给我扣分吗？

先看看我减的什么。

上一份 Work 记的结束，到下一份 Work 记的开始。上一回 `poll` 是在哪一行返回的，下一回 `poll` 又是几点几分几秒进来的，这张表上可没有。何况进一次 `poll`，还可以捞一批活儿。

所以当时非要去看 Spring 注册了个什么任务、填了多长时间。就看这几行挺整齐，反过来让我猜是 `fixedDelay` 还是 `fixedRate`，我可不敢。

但是上篇末尾问的那句话，到这儿，总算能回了。

我没叫。它自己来的。

来了以后呢？

- 把三次决策翻出来，查本地核销、联系商家、请人复核。三条都是 `FINISHED`，三条都是 `VALID_PROGRESS`。
- 商家的证据带着签名送了两遍，`ACCEPTED`、`DUPLICATE`，收件 1 条。
- 普通用户去批，403。管理员去批，`APPLIED`。再送一遍，`IDEMPOTENT_REPLAY`。
- 轮到最后执行，日志里那句 `execution 3`，数了 1 回。
- 管理员去结案，403。换 `SUPER_ADMIN`，200。库里 1 条结案记录。这回带的是 6 号证据。

我还找着一行 `ERROR`。

```text
Agent V1 work stopped permanently workId=15 caseId=3 workType=EXECUTE_RESOLUTION error=ResolutionResultUnknownException: HANDLER_REQUIRES_MANUAL_CONFIRMATION
```

这回，过了。

## 还有个 1，你说我往哪儿加

交卷。

最后那份代码，`91a1a47`。不挑类、不挑方法，整套 `clean verify`。中间的日志省了，摘三行。

```text
[INFO] Tests run: 466, Failures: 0, Errors: 0, Skipped: 0
[INFO] Tests run: 230, Failures: 0, Errors: 0, Skipped: 0
[INFO] BUILD SUCCESS
```

上面 Surefire，110 个类。下面 Failsafe，30 个类。加起来 696 条。

这回写博客，我还拿到一张 370 条的成绩单。最后把前面验库存、支付、权限、Agent 那些专项，跟验时间的合到一起，单跑了一趟。

我就想算一下它是怎么凑出来的。

```text
前面的安全专项              333
看时间和异步推进的那一趟       83
两边都点着名的               63
```

`333 + 83 - 63 = 353`。

再加上刚才多出来的 16 条。

```text
369
```

……

我照着这个数算了两回。我寻思，不能还有一条忘了给我算到 696 里头去吧。

把 370 条的名字拿来。刚才那三摞，一摞一摞地往外拿。

剩这么一位。

```java
SeckillVoucherConsumerHappyPathTest
    .validMessageShouldCreateOrderAndAckOnlyAfterCommit()
```

怎么又是你啊。

第六篇，找谁发的关单消息，找了一大圈，找到一个名字里带 `Consumer` 的。

这回算术怎么都差 1，又在它这儿。

我去翻关单消息那次提交 `c02e707`。改了个生产类，加了个测试类。还有一个文件。

```diff
-    private ObjectMapper objectMapper = new ObjectMapper();
+    private ObjectMapper objectMapper = new ObjectMapper().registerModule(new JavaTimeModule());
```

就这位老同学家里的。

它原来就在 680 条里。这回专项又点了它的名，前头那 353 条里没它。

咱们这回多点了 17 个名字。新来的，16 个。

行，给您把那个 1 加上。

加到 369 那儿。

开头说的第 697 条，没找着。

## 把我的电脑拿走呢

11 月 27 号，我跟你说把 `63a4974` 拿回去跑，有点儿对不住你。还有 47 个文件在我这儿。

12 月 16 号，再来一遍。

从 `91a1a47` 重新克隆，Git 对象也不共用。再给一套空的 MySQL、Redis、RabbitMQ。挑了 171 条，过了 171 条。刚才那 16 条都在里面。171 条也都在 370 条里面。370 条，696 条里全找得到。

然后去起整个应用。先直接起，再带上那几位本地替身，把刚才那趟从 HTTP 走一遍。

我这回特意去翻了最后那一份活儿。

```text
Case 1     RESOLVED
Action 4   RESULT_UNKNOWN
Work 5     TERMINAL_FAILED
```

哎，1 号。

这回这个 1 号，可没让我停下来改两回 Python。

---

我还以为到这里，拿个 JAR 留好，就可以回家了。

| 同一个提交 | 整包 SHA-256，截前 12 位 |
| --- | --- |
| 跑刚才 3 号案子的那份 | `f2c79cf31dbe` |
| 独立克隆下来打的 | `025d7cbb96c1` |
| 696 条那趟留下的 | `96a3d69ff508` |

……您打算让我留哪一个？

最后留的是跑全量那回真正打出来的那份。

三个包，当时都解开了，去掉目录，拿里面每个条目的名字和内容摘要对。1,191 个，挨个儿对得上。ZIP 里记的时间就各不相同，至于整包的差别是不是光这一个原因，没验到那儿。

今天写到这儿，我又把当时封下来的那个 `coupon-0.0.1-SNAPSHOT.jar` 打开了。182,973,743 字节。照那份清单，把这 1,191 个条目又算了一回。都对得上。

既然都解开了，顺手搜个东西吧。

```text
BOOT-INF/classes/application.yaml
BOOT-INF/classes/com/coupon/agent/v1/service/AgentWorkerScheduler.class
```

两个里头，都找着了。

```text
PT1S
```

## 这次实际测到了哪儿

12 月 16 号，北京时间 21:31:42，本地打了个带注释的 Tag，`baseline-v2`。指着 `91a1a47`，1,102 个跟踪文件。

我给自己留下来，往后拿来做 Agent 评测的这一版，得这么用。

全新、隔离，能推倒重来。MySQL、Redis、RabbitMQ 都从空的起，别给我带上一份原来的库存、半截儿没办完的消息。一个应用实例，一个活跃 Worker。`PT1S`，十分钟租约。外头那几位用的是事先约好怎么答的本地替身。

还有上篇那几只钟。JVM 用 UTC。MySQL 呢？那天连应用连接池里那 10 个会话我都去看了，一个个都是 `+00:00`。该拿 JVM、MySQL、Redis 配着量的时间，换个环境还得重新量。

拿个真商家的网络、真支付渠道，换个真模型上去，扛多大流量，一天能稳稳当当地办多少案子，这趟都没给它打过分。撞过号的老预约、以前发出去的老格式关单消息，也没凭这 696 条给它们发张通行证。

前面那张表挑的是跑全了、过了的。头一回跑挂的也还在。R10 头一回全量，628 条过，11 个 Error。R11 头一回，642 条过，8 条挂在 Redis 时间窗。还有上篇单独克隆下来那趟 `38/59`。后头这两回，我后来能让钟差一点儿给大家看，没能坐着时光机回去，把第一次出事那一刻两边的钟给对上。

另有 14 条 Python 诊断单测，过了 14 条。前端也打了包。开头这个 `agent.py`，也别往那 14 条里塞啊。

上面那些 Java、Python、起应用、停进程，都是当时跑的。今天我翻的是当时留下来的 XML、脚本、日志、数据库读数，拿代码和封下来的东西重新对。没趁着过年又把它们全叫回来加班。

## 面试的时候要是问到这个

> 我会拿最后那笔人工结案来说。先把每一步谁能做、做完该留下什么写清楚。商家回两遍，证据生效几份？审批通过了，执行端没给确定结果，可不可以再调？人来结案，前头那次执行的记录该不该变？然后一头走真实 HTTP 和调度，一头用能数调用次数的替身，最后从独立连接查库，对上权限、状态和次数。还有，故意让其中一头出错，看看测试能不能红。我以前有条并发测试，一边空指针，另一边说办完了，整条就过了。

## 收束

写到第十二篇了。

我去翻了一下，{% post_link 我本来在测-RabbitMQ-死信，结果发现-Redis-把两个订单预约-ID-变成了同一个（笑） 第一篇 %}，过了 TL;DR，第一个小标题叫什么？

「一条怎么都能过的断言」。

```java
assertThat(redis.opsForZSet().score(pendingKey, reservationId.toString())).isNull();
```

那会儿我想验，一笔预约没办成，库存退了，待对账的名单上，应该找不着这个号了。

一查，真没有。

我把回补那步拿掉，再查。

也没有。

那天我盯着那个 9，想，我那一份库存到底哪儿去了？

---

到最后签字的时候，手里也有个 9。

这回是{% post_link BugFix｜Redis-扣了库存，数据库却什么都没有 第四篇我亲手停掉 Java 进程 %}那一笔。券 `843012`。Redis 刚扣了库存，还没往 MySQL 里写预约，进程就停了。

拿原来的预约号去找。

```text
7584172269115539466
```

找着了。

| 12 月 16 号，UTC | Redis 库存 | 配额占用 | 预约 Hash 的 PTTL | pending 里这个号的分值 |
| --- | ---: | ---: | ---: | ---: |
| 07:41:52 | 9 | 1 | 898991 | 1797406911935 |
| 12:27:26 | 9 | 1 | -2 | 1797406911935 |

几个钟头过去了，那个只留十五分钟左右的 Hash 已经没了。MySQL 里没这笔预约，回补完成标记也没有。

名单上，这个号还在。连分值都给我原样留着。

这笔是我自己挑的地方停的手，我当然知道我干了什么。留给对账任务的有多少呢？下一笔要是没人站在旁边看着，凭个查不着的预约，能替它把前头扣过几回、退过几回都答了吗？

所以这份就还占着。碰到计划外的，先停下受影响的那一趟，留原来的号、分值、还能抓着的东西，交给人核。那套限频抽样的告警，没法保证每一笔都能赶在 Hash 过期前给它抄下来。人多久能核完，我也没验出来。

我把最后那两行抄到一块儿。

```text
Baseline V2 Freeze       FROZEN
Orphan Hold Final State  OPEN / HELD
```

当时还单独写了一句，清理实验用的容器，不能给我算库存回补。

现在我把第一篇开头那句 `.isNull()`，原封不动拿过来，照着最后这笔留下来的读数，往这儿一放。

它得挂。

**十二篇，终于给我找着一笔，拿着原来的号去查，我就盼着它千万别给我过。**

---

12 月 17 号，我写了篇很短的{% post_link 日常记录｜Baseline-V2-正式冻结完成～从11月27日到12月17日，总算完工啦 日常记录 %}。

> 这下我有了一套可以作为评测对象的 Agent 系统～

当时写到这儿，我就挺开心的。

今天回头看看。

比方说，回头我真拿 3 号案子给模型出道题。查什么、问谁、要不要找人审，前头三回，假如它全给我选对了。

最后那位说，得找人确认。

我在外头写了个 `all`，给模型判了个错。

那我接下来准备怎么改进这个模型呢？

……

劳驾先把出题的那位叫过来一下（笑）。

好啦，BugFix 这一组，写到这儿。

元旦快乐呀～
