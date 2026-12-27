---
title: BugFix｜第一个用户注册成功，第二个直接 500
date: 2026-12-27 13:40:44
categories:
  - [BugFix]
  - [技术手记]
tags:
  - MySQL
  - Spring 事务
  - 唯一索引
  - 外键
  - 集成测试
---

## TL;DR

- 我给 CouponFlow 做最终验收。第一个普通用户注册成功，下了六单。换个手机号，发验证码，200。拿着验证码去登录，500。这两次登录隔了六分多钟。
- 第二个人注册失败，我去数了一下用户。`SELECT COUNT(*) FROM tb_users`，正好是 2。
- 后来我把用户表空着，往权限表里放了一条 `READ`。这回头一个人就注册不了了。换个库，只放 `WRITE`。还是 500，报错的地方往下挪了一行。

## 我今年二月份是不是已经改过这个了？

{% post_link BugFix｜RabbitMQ-延迟消息到期了，订单为什么却关不掉？ 上一篇 %}写完，留了个 500。

我回博客里搜了一下 `createUser`。

2 月 6 号，还真有一篇。{% post_link 技术手记｜改createUser存在性校验挡不住并发重复注册怎么改？ 改 createUser 存在性校验挡不住并发重复注册怎么改？ %}

我当时担心两个人一块儿拿同一个手机号来注册。你查，没人。我查，也没人。然后我俩都插。

这回我把两次登录的时间翻出来了。12 月 16 号，验收脚本收到响应以后记的，换成 UTC，留到毫秒。

```text
06:29:29.630   /api/v1/auth/sms/send    200  OK
06:29:29.712   /api/v1/auth/login/sms   200  OK

06:35:55.964   /api/v1/auth/sms/send    200  OK
06:35:56.042   /api/v1/auth/login/sms   500  INTERNAL_ERROR
```

两个手机号。

中间隔了 6 分 26 秒。

这六分多钟，我干吗去了？

下了六单，停了一回应用，又把它起起来，等 RabbitMQ 的延迟消息到期。光有一张单子我就问了人家六遍钱付了没。

上篇一整篇，夹在这两次登录中间（笑）。

这回轮到我做下一项实验了，编号 FA05。还记不记得{% post_link BugFix｜Redis-扣了库存，数据库却什么都没有 第四篇 %}，我特意挑在 Redis 扣完库存、MySQL 还没插预约的时候，把 Java 进程给弄死了？

我当时给这项实验写的脚本，开头有这么几行。

```python
with app(d/'crash',2) as (p,log):
 auth=user()
 setup(v)
```

`user()` 给我找个新用户，发验证码，登录。`setup(v)` 准备一张券。

我连存日志的文件夹都给它起好名字了，叫 `crash`。

结果进程还好好活着，我的脚本死了。

死在 `auth=user()`。

## 怎么刚好是两个？

我去 MySQL 里看了一眼，第二个人插进去没有。

```sql
SELECT count(*) FROM tb_users;
```

```text
2
```

哎？

那是注册成功了，后面给他发登录凭据的时候出的错？

还好当时多查了一句。

```sql
SELECT r.code, COUNT(*)
FROM tb_user_role ur JOIN tb_role r ON r.id=ur.role_id
GROUP BY r.code;
```

```text
SUPER_ADMIN    1
USER           1
```

……把我自己开通的那个测试管理员给忘了。

这套环境全新初始化的时候，用户表是空的。做实验先开了个超级管理员，再叫第一个普通用户过来下单。现在还是这俩。

`06:36:53`，我从另外一条数据库连接上读到的。顺便还查了下原本打算拿来做实验的那张券，`843011`，0 条。确实没走到 `setup(v)`。

那就去 `crash` 里翻翻。

```text
org.springframework.dao.DataIntegrityViolationException:
...
Cannot add or update a child row: a foreign key constraint fails
...
CONSTRAINT `fk_rp_perm` FOREIGN KEY (`permission_id`)
REFERENCES `tb_permission` (`id`) ON DELETE CASCADE
```

往下翻几行。

```text
LoginServiceImpl.createUser(LoginServiceImpl.java:396)
LoginServiceImpl.getUserAndRoleFromDB(LoginServiceImpl.java:245)
LoginServiceImpl.createUserAndGenerateTokens(LoginServiceImpl.java:767)
LoginServiceImpl.loginByPhone(LoginServiceImpl.java:127)
```

第 396 行。

```java
rolePermissionMapper.addOne(rolePermissionRead);
```

我注册个用户，怎么跑到给角色绑权限这儿来了？

## 谁跟谁绑来着？

我这儿没单独点「注册」这一步。验证码登录，拿手机号查一下，查不到就帮他建个用户。

```java
Users user = usersMapper.getByPhone(phone);
if(user == null){
    user = createUser(phone,request);
}
```

先把管理员放一边，就画俩普通用户，再挑一个 `READ`。

```text
甲 ──┐
     ├── USER ──── READ
乙 ──┘
```

甲、乙在 `tb_users` 里各有一行。中间这个普通用户角色，在 `tb_role` 里只有一行。右边这个权限，在 `tb_permission` 里也只要一行。

左边那两根线，存 `tb_user_role`。

右边那一根，存 `tb_role_permission`。

第 396 行，插的是右边那根。

我把这张表里的主键、索引跟外键摘出来。

```sql
PRIMARY KEY (`role_id`, `permission_id`),
KEY `idx_permission_id` (`permission_id`),
CONSTRAINT `fk_rp_role` FOREIGN KEY (`role_id`) REFERENCES `tb_role`(`id`) ON DELETE CASCADE,
CONSTRAINT `fk_rp_perm` FOREIGN KEY (`permission_id`) REFERENCES `tb_permission`(`id`) ON DELETE CASCADE
```

找找看，哪儿有 `user_id`？

没有。

**乙来了，得给乙添一根线。右边那根，甲来的时候就已经给我连好了。**

### 那我还往里插什么呀？

这个问题我当时显然也考虑过。

第 396 行，连上前后几行再看。

```java
try{
    rolePermissionMapper.addOne(rolePermissionRead);
    rolePermissionMapper.addOne(rolePermissionWrite);
}catch (DuplicateKeyException ignore){
    // 已绑定，忽略
}
```

看，我连注释都写了。哈哈哈哈。

已经有 `(USER, READ)` 这对关系，再插一遍，撞上联合主键，我在下面接着呢。

可人家刚才报的哪个错？

`fk_rp_perm`。

它说的是，**你这次拿来的那个权限 ID，我上权限表里没找着。**

## 有啊，我还查得着呢

还是刚才那条连接。我拿权限表去连角色，摘出普通用户这几行，按权限 ID 排。

| 权限码 | 权限 ID | 角色 |
|---|---:|---|
| auth:login | 1 | USER |
| shop:read | 2 | USER |
| blog:read | 3 | USER |
| blog:write | 4 | USER |
| READ | 7584153620367540227 | USER |
| WRITE | 7584153620367540228 | USER |

前四条，跑完 Flyway 就有了。后两条，按我项目当时的做法，留给普通用户注册的时候建。`blog:read` 跟 `READ` 也是两条不同的记录。

我往上翻了一点儿，找 `rolePermissionRead` 是怎么来的。

```java
RolePermission rolePermissionRead = new RolePermission()
        .setRoleId(roleId)
        .setPermissionId(permissionRead.getId());
```

`permissionRead` 又是哪儿来的？

```java
Long permissionReadId = redisIdWorker.nextId("permission-read");
Permission permissionRead = new Permission()
        .setId(permissionReadId)
        .setCode("READ")
        .setName("读")
        .setCreatedAt(now)
        .setUpdatedAt(now);
```

刚 `new` 的。

我还跑去看了下 `PermissionMapper.xml`，`id` 不为空，这个数就跟着一起插进去。表上写着 `AUTO_INCREMENT`，我自己倒是把号给人家发好了。

接下来建了个 `WRITE`。然后是这么几行。

```java
try{
    permissionMapper.addOne(permissionRead);
    permissionMapper.addOne(permissionWrite);
}catch (DuplicateKeyException ignore){
    // 已绑定，忽略
}
```

哎，这句注释怎么又出来了？

我往回数了一下，刚才连续看了两个 `addOne`。

```text
permissionMapper.addOne       往权限表里插一条 READ
rolePermissionMapper.addOne   给 USER 绑上这条 READ
```

上面那个 `catch` 写着「已绑定」。

**我还没开始绑呢。**

权限表里，除了 `id` 这个主键，另有这么一行。

```sql
UNIQUE KEY `uk_perm_code` (`code`)
```

乙来注册，我给 `READ` 重新领了个号。权限码还叫 `READ`，表里已经有了，往里插的时候 `code` 撞了。我给它接住，继续往下走。

我现在手里这个 `permissionRead`，`getId()` 取出来的是谁？

刚领的那个号。

哪一句把它换成了表里那个 `7584153620367540227`？

我从上面那个 `catch` 一直翻到下面那个 `try`。

没有。

### 那个没插进去的 ID 到底是多少？

我也想把它贴出来，跟上面那个比一比。

当时的异常日志里，SQL 长这样。我去掉点儿空格。

```sql
INSERT INTO `tb_role_permission` (permission_id, role_id)
VALUES (?, ?)
```

两个问号。

要说我当时亲眼看见这俩问号里填的什么，那真没有。哪一个对象传了进来、有哪几个唯一键、最后是哪条外键把它挡回去了，这些能对上。乙那次新领的号，没把实参抓下来。

算了，我重新给它发俩短的吧。

写这篇的时候，我拿当时用的 MySQL 8.0.46 镜像，单独起了个断网的临时库。下面拿短号跑的 SQL，都在这个库里。把项目 V1 里用户、角色、权限和两张关联表的建表语句拎出来，只摆了一小组测试数据。

就拿 `READ` 做实验。`USER` 的 ID 给个 1，库里已经有这么两行。

```text
tb_permission        id = 101, code = READ
tb_role_permission   role_id = 1, permission_id = 101
```

我给第二个 `READ` 领个 201，插进去。

```sql
INSERT INTO tb_permission(id,code,name)
VALUES(201,'READ','test read');
```

```text
ERROR 1062 (23000)
Duplicate entry 'READ' for key 'tb_permission.uk_perm_code'
```

好，假装我刚才那个 `catch` 已经把这句接过去了。再单独跑下一句。

```sql
INSERT INTO tb_role_permission(permission_id,role_id)
VALUES(201,1);
```

```text
ERROR 1452 (23000)
Cannot add or update a child row: a foreign key constraint fails
... CONSTRAINT `fk_rp_perm` FOREIGN KEY (`permission_id`)
REFERENCES `tb_permission` (`id`) ON DELETE CASCADE
```

两个括号里，都是 `23000`。括号前头，一个 1062，一个 1452。

所以我那两句一模一样的 `catch (DuplicateKeyException ignore)`，头一句能接住，后一句怎么没接住？

我拿 `javap` 看了下项目里 Spring 6.1.5 的 `DuplicateKeyException`，把包名省掉。

```java
public class DuplicateKeyException extends DataIntegrityViolationException
```

继承关系往这边走的。原现场冒出来的就是后面那个 `DataIntegrityViolationException`，我在这儿接它的子类，哪儿接得住。

我上面分开跑了两条 SQL，试的是数据库会在哪儿拒绝我。Spring 这边，老代码那次 500 的栈里抓到的是后一个错。第一个错怎么被接过去的，得对着代码看。

得亏后一个没接住。要是再给我一句「已绑定，忽略」，这个 201 究竟绑给谁了？

### 再往上翻几行

我本来想好了，写到这儿就去改 `READ` 和 `WRITE`。

结果看见我给 `USER` 这个角色领号的时候，干的也是这事。

```java
Long roleId = redisIdWorker.nextId("role");
```

`USER` 可是跑完迁移就有的呀。那照我刚才这套说法，甲头一次注册，插用户跟角色那根线的时候就该出错了。还能轮到乙？

再往下看。

```java
try {
    roleMapper.addOne(role);
}catch (DuplicateKeyException ignored){
    // 已存在，忽略
}

// 插入用户角色
roleId = roleMapper.getIdByCode(RoleEnum.USER.getCode());
```

……

我会啊。

## 这回我让第一个人就注册不了

前面还有个 `WRITE`，到现在一句话都没让它说。

再看一遍我原来写的这两行。

```java
permissionMapper.addOne(permissionRead);
permissionMapper.addOne(permissionWrite);
```

它俩住一个 `try`。

要是 `READ` 撞了，下一句轮得到 `WRITE` 吗？

我给 `UserRegistrationIT` 加了个带参数的测试。

```java
@ParameterizedTest
@ValueSource(strings = {"READ", "WRITE"})
void existingPermissionIsPreservedAndTheOtherCreated(String existing) throws Exception {
    observer.update("INSERT INTO tb_permission(code,name) VALUES(?, 'existing definition')", existing);
    var original = observer.queryForMap("SELECT * FROM tb_permission WHERE code=?", existing);
    success(login(1));
    verifyDatabase(1);
    assertThat(observer.queryForMap("SELECT * FROM tb_permission WHERE code=?", existing)).isEqualTo(original);
}
```

两次各起各的库。一个人都还没注册。跑完迁移，我只往权限表里添一条定义，连它到 `USER` 的那根线都不给它添。

继续用改之前的代码跑，去翻 Failsafe 留下来的 XML。

| 事先放进去的 | 来注册的是谁 | HTTP | 栈里指到哪一行 |
|---|---|---:|---|
| READ | 第一个人 | 500 | 396 |
| WRITE | 第一个人 | 500 | 397 |

我给这两行补个行号。

```text
396    rolePermissionMapper.addOne(rolePermissionRead);
397    rolePermissionMapper.addOne(rolePermissionWrite);
```

这次看明白了。

只放 `READ`。插 `READ` 撞了，跳出整个 `try`，`WRITE` 连插都没插。接下来拿着自己刚发的 `READ` 的号去绑，倒在 396。

只放 `WRITE`。先插 `READ`，这回插进去了。再插 `WRITE` 撞了。走到 396 的时候 `READ` 真有这个号，过去了。走到 397，换成 `WRITE` 那个没插进去的号，倒了。

两次实际报的都是 `fk_rp_perm`。中间怎么从一个 `try` 走到另一个 `try`，我是拿着栈里的行号，沿着旧代码走的。

再看看标题。

我把「第二个用户」给拿掉了，毛病还在。把库里预先放的那条权限从 `READ` 换成 `WRITE`，报错的位置就跟着它往下走了一行。

## 到了 397，前面插进去的那些呢？

我挺喜欢这个只放 `WRITE` 的例子的。

走到这里，用户插了，用户角色插了，`READ` 插了，`USER` 跟 `READ` 也绑了。

现在告诉我最后一根线没绑上。

回头看看第一现场，乙没留下来。谁给我收拾的？

我回去找 `createUser` 头上的 `@Transactional`。

```java
private Users createUser(String phone, HttpServletRequest request){
```

没有。

再往外找。还记得刚才那段异常栈里，最下面那个 `loginByPhone` 吗？

Controller 这儿拿的是 `ILoginService`。

```java
return Result.ok(loginService.loginByPhone(dto,request));
```

它调的这个方法上有。

```java
@Transactional(rollbackFor = Exception.class)
public TokenPairVO loginByPhone(SmsLoginDTO dto, HttpServletRequest request) {
```

原始异常栈里能翻着 Spring 的 `TransactionInterceptor.invoke`。测试里我也专门检查了一下拿到的 Bean。

```java
assertThat(AopUtils.isAopProxy(app.getBean(ILoginService.class))).isTrue();
```

这次从外面进 `loginByPhone`，事务已经开了。里面调自己的私有方法，接着用这笔事务。

可我刚才明明看见有两次插入报错。

头一次撞唯一键，怎么还能走到 396？

InnoDB 碰着这种重复键错误，回滚那条插入语句。Java 这边我又把这个异常接住了，方法接着往下跑。[MySQL 手册里这一节](https://dev.mysql.com/doc/refman/8.0/en/innodb-error-handling.html)专门分了哪些错退一句，哪些错退整笔。

后面外键失败，异常一路出了 `loginByPhone`。Spring 才给我把这笔数据库事务回滚了。等外头把 500 回给我，拿另一条连接去看，用户表里仍然只有原来那两位。

### 改完以后，我还专门留了个 500

要证明最后一根线没绑上，前头那些也得跟着撤，我总不能指着那个只放 `WRITE` 的测试说，登录都没过，下面的断言你就当它过了吧。

```java
success(login(1));
verifyDatabase(1);
```

头一句就断了。

所以我另外写了一条。这次 `READ`、`WRITE` 都不预先放。隔离测试库里，专门给 `tb_role_permission` 安了个触发器。

```sql
CREATE TRIGGER reject_write BEFORE INSERT ON tb_role_permission FOR EACH ROW
BEGIN
  IF EXISTS (SELECT 1 FROM tb_permission WHERE id=NEW.permission_id AND code='WRITE') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='isolated WRITE binding rejection';
  END IF;
END
```

注意我这回卡在哪儿。

我得先拿着 `NEW.permission_id`，上权限表里查出来这条权限真的叫 `WRITE`，我才肯给你报这个错。

**上回这个 ID 查不着，给我报错了。这回我非要查得着，才给它报错。**

改完以后，日志里还能摘出来这么两句。

```text
java.sql.SQLException: isolated WRITE binding rejection
SIGNUP request=1 http=500
```

这次 500 是我写在断言里的。

```java
assertThat(login(1)).isEqualTo(new Outcome(500, 0, false));
assertThat(count("tb_users")).isZero();
assertThat(count("tb_user_role")).isZero();
assertThat(count("tb_permission WHERE code IN ('READ','WRITE')")).isZero();
assertThat(grants()).isEqualTo(seeded);
assertThat(redis.keys(REFRESH_KEY.formatted("*"))).isEmpty();
```

用另一个 `DriverManagerDataSource` 连进去查。用户 0，用户角色 0，新增的两条权限一条也没留下。把角色、权限码、权限 ID 连起来排好，跟注册前的 18 条逐条比，一样。

响应里两种登录凭据都是空的，Redis 里也没多出来刷新会话。

这个测试，改之前就能过。

### 那验证码退给我了没？

我翻了一下 `loginByPhone` 里面这几句的顺序。中间的注释省了。

```java
validateCodeWithLua(dto);

Map<String, Object> map = createUserAndGenerateTokens(dto, request);

loginUtils.afterCommit(()->saveRefreshToken((Users) map.get("user"), dto,(String) map.get("tokenId"), (String) map.get("role")));
```

刷新会话排在数据库提交以后。这回连中间那句都没走完。

那第一句呢？

```lua
data['used'] = true
redis.call('SET', codeKey, cjson.encode(data))
```

这两句在 Redis 里早就跑过去了。MySQL 给我回滚用户的时候，管不着它。前面找 Redis 领过的那些 ID，也没给它倒着数回去。

所以，`tb_users` 是空的，刷新会话也是空的。我可没说 Redis 回到了点登录之前。

原来那次 500，我没把同一个验证码掏出来再试一遍。这里说的是代码的先后顺序。要重试，按流程重新拿验证码。

## 照着角色那儿，也查一下 ID，完事儿？

先把两句 `addOne` 拆了。`READ` 已经有了，关 `WRITE` 什么事儿。

```java
bindUserPermission(roleId, "READ", "读", now);
bindUserPermission(roleId, "WRITE", "写", now);
```

每次就办一件。

```java
private void bindUserPermission(Long roleId, String code, String name, LocalDateTime now) {
    // 按手机号查询时可能已经建立了旧快照。当前读才能看到上一个注册事务提交的权限。
    Long id = permissionMapper.lockIdByCode(code);
    if (id == null) {
        id = redisIdWorker.nextId("permission-" + code.toLowerCase(Locale.ROOT));
        permissionMapper.addOne(new Permission().setId(id).setCode(code).setName(name)
                .setCreatedAt(now).setUpdatedAt(now));
    }
    rolePermissionMapper.addOne(new RolePermission().setRoleId(roleId).setPermissionId(id));
}
```

有，拿库里那个。没有，再领号，插进去。插失败了，异常往外走。反正不能再攥着个刚领的号当人家已经收下了。

原先插用户、插角色、绑用户角色，各写了个 `catch (DuplicateKeyException ...)`，这回也都拿掉了。比方说用户表，除了手机号相关的唯一索引，还有个 `uk_uid`。光凭一句「键重复了」，我哪儿知道一定是这个手机号注册过了？

正常的老用户，前面按手机号查着了，压根儿不进 `createUser`。

那二月份我担心的那个呢？同一个新手机号，俩请求一块儿来。

前面那段 Lua 里，按手机号设了个登录互斥，5 秒。验证码验过了，还给它记了个 `used = true`。

可 Redis 数完了这 5 秒，MySQL 那边的事务就一定提交了？

真撞上了用户表的唯一键，MySQL 会把这次插入拦下来。这版没再接住异常去捞个老用户回来，异常往外走，事务回滚。同一个手机号同时来注册，这回我没实测。

那甲已经绑过的那一对，乙这回又拿着一模一样的 ID 来了呢？

`RolePermissionMapper.xml` 里，原来的 `INSERT` 后面加了一句。

```sql
ON DUPLICATE KEY UPDATE permission_id = permission_id
```

好不容易写了个 `UPDATE`，把 `permission_id` 改成 `permission_id`。

这个地方我敢这么写，得回去看前面那张关系表。它能撞的唯一键，只有 `(role_id, permission_id)` 这个联合主键。连俩 ID 都一样，正是我要的那根线。哪天给它加了别的唯一索引，这句也得跟着回头看。[MySQL 手册](https://dev.mysql.com/doc/refman/8.0/en/insert-on-duplicate.html)里还真专门提到了这种情况。

我还拿前面那俩短号试了下。只改绑关系的那条 `INSERT`，后头加上这句，分别跑一回。

| 再给角色 1 绑谁 | 实际结果 |
|---|---|
| 那个没插进去的 201 | 照样报 1452，`fk_rp_perm` |
| 已经绑过的 101 | 成功 |

最后查关系表，还是一行 `(1, 101)`。

所以光往 XML 里添这一行，开头那位照样得吃个 500。

### 那你怎么又写回「先查再插」了？

二月份那篇博客，我找了句自己写的话。

> 所以这种「先查再插」在并发下必挂。

好。

现在我先按 `code` 查权限，没有我再插。怎么，过了十个月，就不怕两个人都查不到了？

上面贴的那个方法里，我还没讲 `lockIdByCode`。

而且我写了俩。

```sql
SELECT id FROM tb_role WHERE code = #{code} AND status = 1 FOR UPDATE
```

```sql
SELECT id FROM tb_permission WHERE code = #{code} FOR UPDATE
```

头一句，插完新用户、写用户角色关系之前就跑了。拿的是所有新注册的普通用户都得用的那一行 `USER`。这套全新初始化的库里，早给它备好了。

`tb_role` 的 `code` 上有个唯一索引，叫 `uk_role_code`。我还特意往下翻了几行。要是没查着启用的 `USER`，底下还留了个分支，重新领个号，试着插一条。这个分支我只看了代码，这回没跑到。

两个人可以各自插自己的用户。到了这儿，甲用 `FOR UPDATE` 拿了 `USER` 这一行的排他锁，乙就得等。

甲照着 `READ`、`WRITE` 这个顺序办完，从 `createUser` 里出来了。乙能往下走了吧？

还得等。

我那个 `@Transactional` 写在外头的 `loginByPhone` 上呢。甲后面还得查角色、更新登录信息、生成 Token。等这笔事务提交了，锁才松开。前面那个往 Redis 里存刷新会话的 `afterCommit`，乙倒不用等它跑完。

这下我又有个问题。

**我都让乙等到甲提交完了。下面查权限那句，普普通通查一下，还查不着吗？**

### 我把 FOR UPDATE 加上，又给它删了

拿刚才那个小库，把我怎么往里放的 101 也交代一下。

两条连接，MySQL 8.0.46，隔离级别 `REPEATABLE READ`。先放好角色 `USER`，这时候还没有 `READ`。我让乙先来。

```sql
-- 乙，连接 10
START TRANSACTION;
SELECT * FROM tb_users WHERE phone = 'B' AND status IN (1,3);
```

`B` 是我在实验里随便填的占位符。这一句查完，0 行。乙先停在这儿，事务别提交。

然后让甲进来。甲是连接 11，插自己的用户，锁 `USER`，绑用户角色，把 `READ` 和那根线插进去，提交。我只拿了一个权限试。

```sql
-- 甲这个事务的最后几句
INSERT INTO tb_permission(id,code,name) VALUES(101,'READ','test read');
INSERT INTO tb_role_permission (permission_id,role_id) VALUES(101,1);
COMMIT;
```

甲自己再查，`(1, 101)` 已经在了。

再换回乙。插乙的用户，也拿到 `USER` 这行的锁，查回来 `role_id` 是 1，用户角色也绑了。

接着，**同一条连接，同一笔事务**，挨着跑下面三句。

```sql
SELECT id FROM tb_permission WHERE code='READ';
SELECT id FROM tb_permission WHERE code='READ' FOR UPDATE;
SELECT id FROM tb_permission WHERE code='READ';
```

| 连接 10 | 查着什么了 |
|---|---|
| 第一句 | 0 行 |
| 第二句 | 101 |
| 第三句 | 0 行 |

……

我真没删。

而且我这回连「锁到底等没等够」都不用猜。甲提交了以后，我才让乙接着跑的。

乙头一回普通查询是什么时候？

往上翻。那句拿 `B` 查手机号的。

查的是用户表，跟权限表连个 `JOIN` 都没有。我还特意查了个空。

可在这笔 `REPEATABLE READ` 事务里，第一次[一致性读](https://dev.mysql.com/doc/refman/8.0/en/innodb-consistent-read.html)已经把快照定下来了。那时候甲还没进来呢。乙再普通地查权限表，沿用的还是这份快照。

中间那句带 `FOR UPDATE`，做的是[锁定读](https://dev.mysql.com/doc/refman/8.0/en/innodb-locking-reads.html)，能读到甲刚提交的 101。然后我把 `FOR UPDATE` 一删，它又接着看原来那份快照了。

「等他提交完了再查」，这句话我以前说得还挺顺口。现在还得多问一句。

拿哪种 `SELECT` 查？

这三句，是写博客的时候另外摆的两条连接。开头那两位差着六分多钟，我可没让乙从甲注册之前一直开着个事务等上篇那六单跑完。那次只要前一个人已经把权限建好了，后一个人就能撞上。旧代码拿权限 ID 的地方连一句 `SELECT` 都没写。

## 这回终于真让他们一块儿来了

先把刚才那俩只放了一条权限就能让我栽跟头的库，按原样重新准备一遍。

我故意给预先插进去的那条起了个名字，叫 `existing definition`。前面不是还有个 `.setName("读")`、`.setName("写")` 吗？我想看看它会不会顺手给我改了。

改完头一轮，注册测试打印的授权关系里，我摘出这两列 ID。

| 注册前只放了 | 注册后 READ 的 ID | 注册后 WRITE 的 ID |
|---|---:|---:|
| READ | **10** | 7584171611985543170 |
| WRITE | 7584171642050314242 | **10** |

两套新库，种子权限各有 9 条。我预先放进去的那一条，两边都分到了 10。

10 跟着我放进去的那条权限走。新建的那一条才去找 Redis 领了号。预先那一行，连同我给它起的怪名字，`SELECT *` 拿出来跟之前逐列比，没改。

再换一组，什么都不提前放。三个人挨个儿注册。

```text
SIGNUP request=1 http=200
SIGNUP request=2 http=200
SIGNUP request=3 http=200
```

头一个人注册完，我把所有角色的授权关系存了一份，等第三个注册完了再去比。

| 这一组 | 用户 | 用户角色关系 | 角色权限关系 | USER 绑的 READ | USER 绑的 WRITE |
|---|---:|---:|---:|---:|---:|
| 第一个注册完 | 1 | 1 | 20 | 7584171676410052610 | 7584171676410052611 |
| 第三个注册完 | 3 | 3 | 20 | 7584171676410052610 | 7584171676410052611 |

我怕它偷偷给我换了号，凑够 20 条就回来交差。断言是这么写的。

```java
var original = grants();
assertThat(success(login(2))).isNotEqualTo(first);
success(login(3));
verifyDatabase(3);
assertThat(grants()).isEqualTo(original);
```

`grants()` 里查的是角色码、权限码、权限 ID，排好序，二十条一起比。

再换一组。六个不同的手机号，六个线程，拿个 `CyclicBarrier`，凑齐了一块儿往下跑。等大家到齐，最多 10 秒。每个 `Future` 的结果挨个儿取，每次取最多等 30 秒。

我把改之前和改完头一轮的日志，按请求编号排了一下。

| 请求编号 | 1 | 2 | 3 | 4 | 5 | 6 |
|---|---:|---:|---:|---:|---:|---:|
| 改之前 | 500 | 500 | 500 | 200 | 500 | 500 |
| 改完 | 200 | 200 | 200 | 200 | 200 | 200 |

好嘛，原来那一轮，连第一个人都轮不到 1 号当（笑）。

六个 200，拆出来六个不同的用户 ID。签名、`USER` 角色、手机号对应的数据库 ID 和刷新会话都验了。再查库，六个用户，六条用户角色关系。

右边呢？

还是 20 条。

这里我拿一行共享的 `USER`，让不同新用户注册的时候也得排一会儿队。六个人都能办完，跟一秒能办多少人，是两个问题。同一个手机号同时来六次，也没拿这组数据替它答。

## 这次实际测到了哪儿

最早那个 500，出在 CouponFlow 最终验收，单独记了个 P1。用的是完整应用、实际 HTTP、本地模拟短信和合成用户。没接真实短信，也没拿真实用户试。

后面那组 `UserRegistrationIT`，我把同一份测试放到改之前的 `59ceb7e` 上跑了一遍。修复提交是 `2d16556`。

| 注册测试 | 改之前 | 改完 |
|---|---|---|
| 三人挨个儿来 | 第二位 500，第三位没跑到 | 通过 |
| 先放 READ | 396 行，500 | 通过 |
| 先放 WRITE | 397 行，500 | 通过 |
| 同一个人等登录互斥过期，再登一遍 | 通过 | 通过 |
| 六个不同的人一块儿来 | 1 个 200，5 个 500 | 通过 |
| 故意拒绝 WRITE 绑定，检查回滚 | 通过 | 通过 |

这六项各自起 MySQL 和 Redis。测试自己在 Redis 里备验证码，走 MockMvc 调 Controller，校验的 Lua、Spring 事务、MyBatis、数据库外键都真的跑。开头那两次 HTTP 则是完整应用在端口上接的。

要是去翻当时那轮 Maven 结果，会看见改之前过了 6 条，挂了 4 条。里面还有 4 条调度测试。单拎注册出来，改之前 2/6，改完 6/6。

最终那版 `91a1a47`，联合专项 370 条、全量 696 条、独立克隆专项 171 条里，这六项都过了。还是六项。没给自己凑个十八项出来。

原来给 `USER` 初始化 `READ`、`WRITE` 的规矩留着。两个管理员角色的授权关系没加。完整应用里拿普通用户去建 Agent 案子、去审批，也都吃了 403。

## 面试的时候要是问到这个

> 我碰到过一个注册问题，两个不同手机号顺着注册，第二个就报外键错误。我先看报错的表，发现出错的是角色绑权限。这份权限所有普通用户共用。旧代码提前生成了权限 ID，插入时权限码重复，接住异常以后，仍然拿没落库的新 ID 去绑角色。我把两个权限拆开处理，在注册事务里先锁共享角色，按权限码做当前读，复用真实 ID，缺的才建。关系表按联合主键幂等写入。除了测并发注册，我还让数据库在最后一条绑定上主动报错，从独立连接检查前面的写入都回滚了。Redis 已经消费掉的验证码，得另算。

## 收束

我后来把二月份那篇四十来行的博客，从头到尾又看了一遍。

里面有一句话，原样摘过来。

> DuplicateKeyException: 查已有user，直接用

这个 `user`，我当时还知道去查。

写到 `role` 的时候，我也记得去查。

再往下写到 `permission`。

```java
// 已绑定，忽略
```

二月份的我，在「直接用」前面，还给我留了三个字。

**查已有。**

这么短一句笔记，我偏偏把这三个字给忽略了。

---

对了，开头那个叫 `crash` 的文件夹。

后来注册修完，我又去做了一回。中间还让一个写错了导入的 Python 脚本绊了一跤。等我真把请求发出去，用的是新用户，新券，`843012`。

```text
exit = 76
```

终于轮到 Java 死了。

Redis 库存 10 变 9，数据库里没查到这笔预约。第四篇那次实验，到这儿才算接上。那一份库存还占着。

再说回上一篇那几张付了钱、发了券的订单。验券发给谁了，我老要去预约表里翻一列，叫 `instance_id`。

我做数据库迁移验收的时候，另外起了个库。53 个版本跑完，把这列改了个名字，叫 `previous_instance_id`。

再去问 Flyway，校验过得了吗？

```text
PASS
```
