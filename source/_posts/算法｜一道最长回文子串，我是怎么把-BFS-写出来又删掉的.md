---
title: 算法｜一道最长回文子串，我是怎么把 BFS 写出来又删掉的
date: 2026-12-17 12:44:52
categories:
  - 算法
tags:
  - 最长回文子串
  - 滑动窗口
  - BFS
  - 上界剪枝
  - 双指针
  - Manacher
  - DP
mathjax: true
---
## 滑动窗口为什么不行

上上月做算法，做到最长回文子串。我一看，哎，跟第三题像，那不如来滑动窗口吧？
但仔细一想，回文子串不适合用滑动窗口来解题。
比如，ba不是回文，扩展成bab就变成回文了，扩展成baba，又不是回文了。所以这题不适合滑动窗口，因为回文不具备适合收缩窗口的单调性。

## 先套一个 BFS

那第二个想法，就是直接BFS。毕竟刚做过烂橘子，直接把烂橘子的BFS模板嫁接过来，不也行？
思路是两层：
1. 中心扩展：从一个中心向左右检查回文。
2. BFS扩散：当前中心检查完，再去寻找其他中心。

于是代码如下：
```Java
class Solution {
    public String longestPalindrome(String s) {
        int n = s.length();
        if (n < 2) return s;

        Queue<Integer> queue = new ArrayDeque<>();
        boolean[] visited = new boolean[n];

        int mid = (n - 1) / 2;
        queue.offer(mid);
        visited[mid] = true;

        int bestStart = 0, maxLen = 1;

        while (!queue.isEmpty()) {
            int center = queue.poll();

            // 分别检查奇数和偶数回文
            int len1 = expand(s, center, center);
            int len2 = expand(s, center, center + 1);

            int len = Math.max(len1, len2);

            if (len > maxLen) {
                maxLen = len;
                bestStart = center - (len - 1) / 2;
            }

            // 将相邻中心加入队列
            int left = center - 1;
            int right = center + 1;

            if (left >= 0 && !visited[left]) {
                visited[left] = true;
                queue.offer(left);
            }

            if (right < n && !visited[right]) {
                visited[right] = true;
                queue.offer(right);
            }
        }

        return s.substring(bestStart, bestStart + maxLen);
    }

    private int expand(String s, int left, int right) {
        while (left >= 0 && right < s.length()
                && s.charAt(left) == s.charAt(right)) {
            left--;
            right++;
        }

        return right - left - 1;
    }
}
```
把每个字符下标视为一个节点，左右相邻下标是它的邻居。BFS 负责遍历中心，中心扩展负责计算回文。
这版可以正确求解，时间复杂度 O(n²)，辅助空间复杂度 O(n)。

但是BFS在这道题，到底有没有收益呢？
做烂橘子的时候，每个格子是一个节点，邻居关系对应橘子的传播路径，BFS的层数代表腐烂需要的分钟数。
在最长回文子串中：每个中心是一个节点，相邻中心可以通过center加减1找到，但一个中心的回文长度，并不能像橘子腐烂那样“传播”给相邻中心——中心之间没有BFS意义上的相邻传播关系。因此，BFS只是改变了检查中心的顺序。

假设字符串长度为7，BFS从中心3出发，逐层访问所有中心。
普通中心扩展是按照：
`0->1->2->3->4->5->6`进行。

BFS是按照：
`3->2->4->1->5->0->6`进行。

但是二者都得访问这7个中心。

所以，普通中心扩展的时间复杂度O(n²)，辅助空间O(1)，遍历中心是顺序遍历，优势是简洁。
BFS中心扩展的时间复杂度是O(n²)，辅助空间是O(n)，遍历中心是分层遍历，优势是可以联系图搜索状态管理。

BFS的问题是：中心之间没有天然可利用的传播关系。

## 加上界剪枝

到此为止，是不是很漂亮的可以放弃BFS，找标准解了呢？非也非也。
我又做了一个小优化。

因为我发现，对于中心c，可以分别考虑两种情况。
1. 奇数回文：以c为中心。
$$
L_{\text{odd}}=2\min(c,n-1-c)+1
$$

2. 偶数回文：以c和c+1为中心。左边最多有c+1个字符（下标0到c），右边最多有n-1-c个字符（下标c+1到n-1），所以：
$$
L_{\text{even}}=2\min(c+1,n-1-c)
$$

记 m = min(c, n-1-c)，奇数上界是 2m+1，偶数上界不会超过 2m+2，所以 2m+2 是两者共同的一个宽松上界。
于是上界剪枝可以先粗略地写成：
```Java
int center = queue.poll();

if (2 * Math.min(center, n - 1 - center) + 2 <= maxLen)
    continue;
```

如果想更精确，可以写成：
```Java
int oddMax = 2 * Math.min(center, n - 1 - center) + 1;

int evenMax = 2 * Math.min(center + 1, n - 1 - center);

int upperBound = Math.max(oddMax, evenMax);

if (upperBound <= maxLen) continue;
```

但是需要注意，“上界从中间向外单调不增”只在同一侧向外扩展的时候成立，整个BFS队列的访问顺序下，上界未必单调。
假设n = 6，我们从center = 2出发，BFS访问顺序是`2->1->3->0->4->5`：
- 用宽松上界，依次是`6->4->6->2->4->2`；
- 用精确上界，依次是`6->4->5->2->3->1`。

两种都不是全局递减。

我们甚至可以构造一个案例：s = `zaaaaa`：
1. 中心2：最长扩展出`aaaa`（下标1到4），maxLen = 4；
2. 中心1：上界为4，不超过maxLen，可以直接跳过；
3. 中心3：上界为5，继续扩展，得到`aaaaa`（下标1到5），长度为5。

因此，
```Java
if(upperBound <= maxLen) continue;
```
是正确的。它成立靠两点：
1. continue发生在把邻居入队之前，所以它放弃的是当前中心，以及这一侧尚未探索的所有外侧中心（外侧中心只能由它入队）；
2. 同一侧往外走，上界单调不增，当前中心都刷新不了答案，更外侧的也不可能。

但是：
```Java
if(upperBound <= maxLen) break;
```
是错误的。因为它会连队列里另一侧的中心一起放弃，比如上面例子里的中心3。

这个写法要保留我们之前的那套从中间出发，通过center加减1扩展，用visited去重的BFS。

那么这个优化什么时候有效呢？
比如字符串：`aaaaaaaaa`，中间中心一下就能找到长度为9的回文。随后左右相邻中心的理论上界都小于9（中心3是8，中心5是7），整个搜索很快就能结束。
原本BFS需要逐一检查所有中心，现在只需要做中间的一次完整扩展。

但是如果中间附近没有长回文，就仍然需要继续搜索较多中心，因此最坏时间复杂度还是O(n²)，只是实际计算量可能显著下降。

这一版本优化后的代码如下：
```Java
class Solution {
    public String longestPalindrome(String s) {
        int n = s.length();
        if (n < 2) return s;

        Queue<Integer> queue = new ArrayDeque<>();
        boolean[] visited = new boolean[n];

        int mid = (n - 1) / 2;
        queue.offer(mid);
        visited[mid] = true;

        int bestStart = 0, maxLen = 1;

        while (!queue.isEmpty()) {
            int center = queue.poll();

            // 上界剪枝：continue发生在邻居入队之前，
            // 所以同时放弃了这一侧更外面的所有中心
            if (upperBound(center, n) <= maxLen) continue;

            // 分别检查奇数和偶数回文
            int len = Math.max(
                expand(s, center, center),
                expand(s, center, center + 1)
            );

            if (len > maxLen) {
                maxLen = len;
                bestStart = center - (len - 1) / 2;
            }

            // 将相邻中心加入队列
            int left = center - 1;
            int right = center + 1;

            if (left >= 0 && !visited[left]) {
                visited[left] = true;
                queue.offer(left);
            }

            if (right < n && !visited[right]) {
                visited[right] = true;
                queue.offer(right);
            }
        }

        return s.substring(bestStart, bestStart + maxLen);
    }

    // 当前中心能形成的最大回文长度
    private int upperBound(int c, int n) {
        int oddMax = 2 * Math.min(c, n - 1 - c) + 1;
        int evenMax = 2 * Math.min(c + 1, n - 1 - c);

        return Math.max(oddMax, evenMax);
    }

    // 中心扩展
    private int expand(String s, int left, int right) {
        while (left >= 0 && right < s.length()
                && s.charAt(left) == s.charAt(right)) {
            left--;
            right++;
        }

        return right - left - 1;
    }
}
```
这版本没有改变最坏时间复杂度和空间复杂度，但在有利的输入上（比如全相同字符），实际计算量可以从O(n²)降到O(n)。

为什么实际性能可能提升巨大？
假设输入：`aaaaaaaaa`，未剪枝版本会检查9个中心，每个中心都要向两侧扩展，整体是O(n²)；
剪枝版本是：
1. 从最中间的center = 4出发
2. 一次扩展就发现长度为9的回文。
3. maxLen = 9;
4. 接下来检查中心3和5，发现理论上界都小于9
5. 直接剪掉两侧分支，结束。

那为什么最坏仍然是O(n²)？
假设一个字符串：`aaaaaaaabbbbbbbb`；
左右各自一大串相同字符，但整体不是回文。
此时：
1. 第一个中心（下标7）在a和b的分界处，找不到很长的回文。
2. BFS向两边探索，会逐渐发现更长的回文。
3. 很多中心的理论上界仍然高于maxLen，无法提前剪枝。
4. 大量中心仍然需要扩展较长的距离。

推广到前一半全是a、后一半全是b（各n/2个），就能构造出剪枝之后仍然为Θ(n²)的情况。
我写了个小脚本，统计expand里成功扩展的次数：

| 输入 | n | 未剪枝 | 剪枝后 |
|---|---|---|---|
| a…ab…b（各一半） | 2000 | 1001000 | 500500 |
| a…ab…b（各一半） | 16000 | 64008000 | 32004000 |
| 全是a | 16000 | 128008000 | 16000 |

对半分的输入，剪枝后大约是n²/8，只比未剪枝少了一半；全是a的输入，剪枝后只要n次。
所以剪枝并没有改变最坏情况的复杂度阶数。

空间复杂度为啥没变？
因为当前BFS用了：

```Java
boolean[] visited = new boolean[n];
Queue<Integer> queue = new ArrayDeque<>();
```

visited一开始就分配了n个位置，因此无论剪掉多少中心，辅助空间仍然是O(n)。
但是真正占用O(n)空间的是visited，而不是队列。因为一维相邻中心的BFS中，队列实际上只需要O(1)空间。

## 删掉 BFS：双指针 + 上界剪枝

那么问题来了，既然中心从两边探索，那不如直接维护2个向外移动的中心指针，省去队列和visited，把辅助空间降到O(1)？

嗯，于是第三种解法：双指针+上界剪枝就出炉了。
代码如下：
```Java
class Solution {
    public String longestPalindrome(String s) {
        int n = s.length();
        if (n < 2) return s;

        int bestStart = 0, maxLen = 1;

        // 从字符串中间向两侧搜索
        int leftCenter = (n - 1) / 2;
        int rightCenter = leftCenter + 1;

        while (leftCenter >= 0 || rightCenter < n) {

            // 1. 搜索左侧中心
            if (leftCenter >= 0) {

                // 当前中心的理论上界已经无法刷新答案
                if (upperBound(leftCenter, n) <= maxLen) {
                    leftCenter = -1; // 剪掉整个左侧剩余分支
                } else {
                    int len = Math.max(
                        expand(s, leftCenter, leftCenter),
                        expand(s, leftCenter, leftCenter + 1)
                    );

                    if (len > maxLen) {
                        maxLen = len;
                        bestStart = leftCenter - (len - 1) / 2;
                    }

                    leftCenter--;
                }
            }

            // 2. 搜索右侧中心
            if (rightCenter < n) {

                if (upperBound(rightCenter, n) <= maxLen) {
                    rightCenter = n; // 剪掉整个右侧剩余分支
                } else {
                    int len = Math.max(
                        expand(s, rightCenter, rightCenter),
                        expand(s, rightCenter, rightCenter + 1)
                    );

                    if (len > maxLen) {
                        maxLen = len;
                        bestStart = rightCenter - (len - 1) / 2;
                    }

                    rightCenter++;
                }
            }
        }

        return s.substring(bestStart, bestStart + maxLen);
    }

    // 当前中心能形成的最大回文长度
    private int upperBound(int c, int n) {
        int oddMax = 2 * Math.min(c, n - 1 - c) + 1;
        int evenMax = 2 * Math.min(c + 1, n - 1 - c);

        return Math.max(oddMax, evenMax);
    }

    // 中心扩展
    private int expand(String s, int left, int right) {
        while (left >= 0 && right < s.length()
                && s.charAt(left) == s.charAt(right)) {
            left--;
            right++;
        }

        return right - left - 1;
    }
}
```
改造之后的代码，最坏时间O(n²)，辅助空间O(1)，保留了整条分支剪枝。
本次最关键的变化是，以前BFS需要：
```Java
Queue<Integer> queue = new ArrayDeque<>();
boolean[] visited = new boolean[n];
```

现在只需要：
```Java
int leftCenter = (n - 1) / 2;
int rightCenter = leftCenter + 1;
```

这里有个需要注意的点，就是：
```Java
if (upperBound(leftCenter, n) <= maxLen) {
    leftCenter = -1;
}
```
leftCenter可以直接设置为-1，而不是只写成`leftCenter--`。因为左侧越往外走，上界单调不增。
假设左侧中心上界依次是：8->6->4->2，如果当前maxLen = 6，那么上界为6的中心不值得检查，后面上界为4，2的中心同样不值得检查。

所以可以直接停止整个左侧搜索。
右侧同理。但左右两边需要独立判断，不能因为左侧剪枝就停止右侧。

## 和 Manacher（马拉车）算法对比

这题还有一个经典的Manacher（马拉车）算法版本，它跟我们刚才的双指针剪枝有什么区别？
讲之前，先贴出来一版马拉车算法的代码。
```Java
class Solution {
    public String longestPalindrome(String s) {
        int n = s.length();
        if (n < 2) return s;

        // 1. 预处理：统一奇数、偶数回文
        StringBuilder sb = new StringBuilder();
        sb.append('^').append('#');

        for (int i = 0; i < n; i++) {
            sb.append(s.charAt(i)).append('#');
        }

        sb.append('$');

        String t = sb.toString();
        int m = t.length();

        // p[i]：以 i 为中心的最长回文半径
        int[] p = new int[m];

        // 当前已知最右侧回文的中心和右边界
        int center = 0;
        int right = 0;

        int maxLen = 0;
        int bestCenter = 0;

        // 2. 遍历每个中心
        for (int i = 1; i < m - 1; i++) {

            // 当前中心关于 center 的镜像位置
            int mirror = 2 * center - i;

            // 3. 信息复用：利用镜像位置已有的回文半径
            if (i < right) {
                p[i] = Math.min(
                    right - i,
                    p[mirror]
                );
            }

            // 4. 只扩展尚未确定的部分
            while (t.charAt(i + p[i] + 1)
                    == t.charAt(i - p[i] - 1)) {
                p[i]++;
            }

            // 5. 更新最右侧回文区间
            if (i + p[i] > right) {
                center = i;
                right = i + p[i];
            }

            // 6. 更新最长回文
            if (p[i] > maxLen) {
                maxLen = p[i];
                bestCenter = i;
            }
        }

        // 7. 转换回原字符串下标
        int start = (bestCenter - maxLen) / 2;

        return s.substring(start, start + maxLen);
    }
}
```
这版的最坏时间复杂度和最好时间复杂度都是O(n)，辅助空间是O(n)。中心遍历的方向是从左到右。
这次的优化核心是镜像半径复用。

跟我们之前双指针+上界剪枝版本的代码区别是？
双指针+上界剪枝版是根据当前位置和字符串边界，计算这个中心可能形成的最大回文长度。如果这个长度都无法超越当前答案，就不再检查这个中心以及外侧中心。
这更近似一种典型的分支限界（Branch and Bound）。

马拉车算法的核心是：不重新计算，直接借用之前的结果。
假设字符串 `abacaba` 中已经发现了一个很长的回文（已知回文区间 `[0, 6]`，中心 `C = 3`，右边界 `R = 6`）。因为马拉车是从左往右遍历的，现在走到位置 `i = 4`，它的镜像位置是 `j = 2C - i = 2 * 3 - 4 = 2`。
也就是说位置 4 和位置 2 关于中心 C 对称。位置 2 的回文半径之前已经算过，所以位置 4 的一部分回文半径就能直接从位置 2 借过来。（注：这里为了直观用原串下标举例，实际代码是在插入 `#` 后的字符串 `t` 上计算的。）

马拉车利用这个性质：当 `i < R` 时，可以先得到一个起步半径：

$$
P[i] = \min(P[2C - i], R - i)
$$

这里 C 是当前已知最右侧回文的中心，R 是该回文的右边界，`2C - i` 是当前中心的镜像位置，$P[i]$ 是当前中心已经可以确定的起步回文半径（如果 `i >= R`，就从 0 开始）。

然后就可以在这个起步半径的基础上，只继续扩展尚未确定的部分。

这跟我们之前的双指针算法区别在哪？
以全相同字符（整个字符串就是回文）为例，双指针算法：
1. 从中间开始。
2. 一次扩展，发现整个字符串就是回文。
3. 当前 maxLen = n。
4. 其他中心的理论上界全部不超过 n。
5. 剪掉剩余搜索。

马拉车算法是：
1. 从左向右遍历中心。
2. 第一次发现较大的回文。
3. 后续中心通过镜像位置复用已计算的半径。
4. 只扩展尚未确定的区域。

双指针只在有利输入上能做到 O(n)；马拉车在任何输入上都是 O(n)，两者依赖的性质和适用范围都不同。

举个例子，假设字符串前一半全是 `a`、后一半全是 `b`（各 n/2 个）。我们的双指针算法需要逐步发现更长的局部回文，期间大量中心的上界仍然超过当前答案，导致反复扩展，这类输入就会退化到 O(n²)。

而马拉车算法不会因为这种情况退化。它的右边界只会持续地向右推进，整个过程中重复比较的工作被摊还控制在 O(n) 级别。

这是两种不同的搜索思路：
1. 证明某些状态不值得搜索，直接跳过；
2. 利用已经计算过的信息，降低后续状态的计算成本。

双指针走的是第一条，马拉车走的是第二条。

## 再看 DP：为什么它其实是一条条状态链

当然，这题还有一个经典解法，就是DP，甚至被一些教程推荐成DP入门题。但是实际用DP跑完，效率并不高。为什么呢？
虽然 `dp[i][j]` 复用了 `dp[i+1][j-1]`，靠这个把暴力的 O(n³) 降到了 O(n²)，但每个状态只会被**一个**外层状态引用，形成一条条互不相交的链，并不像经典 DP 那样被多个状态反复复用。

假设一个状态：

$$
dp[3][6]
$$

它作为内部子串，只会被下面这个状态直接引用：

$$
dp[2][7]
$$

不会被 `dp[1][8]` 直接引用，也不会被其他区间引用。因为一个区间的直接外层只有一个 `[i-1, j+1]`，所以每一个状态最多只有一个直接的父节点。省掉的那一维，其实中心扩展不建表也能省掉。

这和很多经典DP不同，比如斐波那契数列：

$$
f(n)=f(n-1)+f(n-2)
$$

同一个子问题会被多个状态反复引用，避免重复计算。
但这题不同。

而且这题用DP建表比较浪费。
```Java
boolean[][] dp = new boolean[n][n];
```
需要计算的状态数量是：
$$
\frac{n(n-1)}{2} + n = \frac{n(n+1)}{2}
$$

其中：
- n 个单字符区间。
- n(n-1)/2 个长度至少为 2 的区间。
时间复杂度 O(n²)，空间复杂度 O(n²)。

而我们最终只需要知道最长回文的起点和长度。
大量中间状态计算完毕之后，实际上没有其他地方需要再次读取它们。
所以对于「最长回文子串」这个单一目标，二维表确实显得比较重。

另外，标准DP会遍历所有可能的区间，所以即使内层区间已经不是回文，外层区间仍然要被算一遍。
但是中心扩展则不然，如果某个中心向外扩展，发现当前区间不是回文，那么更大的同中心区间也不可能是回文，直接停止即可。

那么DP解法就此废了吗？非也非也。
DP实际上就是把中心扩展拆成了状态链。
以长度为 7 的字符串为例：
- 奇数回文（以 3 为中心）：`dp[3][3] -> dp[2][4] -> dp[1][5] -> dp[0][6]`；
- 偶数回文（以 3、4 为中心）：`dp[3][4] -> dp[2][5] -> dp[1][6]`。

每一条链都对应一个固定中心，状态逐渐朝外扩展。
而每一条链实际上就是：中心 -> 向外扩展一层 -> 再扩展一层 -> 再扩展一层。

跟中心扩展异曲同工～
区别只是DP把所有区间状态都计算出来，中心扩展则从中心开始，遇到第一个不成立的状态就停止。也就是后者利用了DP状态链的单调失败性质，省掉了后续无意义的计算。

既然这样，DP写法能不能压缩空间？
答案是：能。

只依赖上一行的一个位置，可以把DP压缩成一维数组。
```Java
class Solution {
    public String longestPalindrome(String s) {
        int n = s.length();
        if (n < 2) return s;

        boolean[] dp = new boolean[n];

        int start = 0;
        int maxLen = 1;

        for (int i = n - 1; i >= 0; i--) {
            dp[i] = true;

            for (int j = n - 1; j > i; j--) {

                dp[j] = s.charAt(i) == s.charAt(j)
                        && (j - i < 2 || dp[j - 1]);

                if (dp[j] && j - i + 1 > maxLen) {
                    maxLen = j - i + 1;
                    start = i;
                }
            }
        }

        return s.substring(start, start + maxLen);
    }
}
```

这代码需要注意，必须从右往左遍历，因为 `dp[j-1]` 必须保留上一轮的值，也就是 `dp[i+1][j-1]`，如果从左到右更新，就会把它覆盖成当前行的数据。

优化之后的DP时间复杂度 O(n²)，空间复杂度 O(n)。空间虽然压缩了，但仍然需要遍历所有区间。

## 总结对比

最后把这篇里出现过的几种解法放在一起对比：

| 写法 | 最坏时间 | 辅助空间 | 特点 |
|---|---|---|---|
| 普通中心扩展 | O(n²) | O(1) | 顺序遍历，最简洁 |
| BFS 中心扩展 | O(n²) | O(n) | 只改变了遍历顺序，没有实际收益 |
| BFS + 上界剪枝 | O(n²) | O(n) | 有利输入可降到 O(n)，但 visited 仍占 O(n) |
| 双指针 + 上界剪枝 | O(n²) | O(1) | 保留整侧剪枝，去掉队列和 visited |
| 二维 DP | O(n²) | O(n²) | 遍历全部区间，没有提前终止 |
| 一维 DP | O(n²) | O(n) | 空间压缩，但仍然遍历全部区间 |
| Manacher（马拉车） | O(n) | O(n) | 镜像复用，任何输入都是线性 |

回头看，BFS 最后被我删掉了，但它不是白写的：它带来了「从中间往外」这个访问顺序。正是这个顺序让每一侧的上界单调不增，整侧剪枝才成立——如果按 `0->n-1` 顺序遍历，上界是先升后降的，就没法这么剪。

再往大看，这道题的几种解法其实对应着不同的优化思路：DP 是把所有区间全算一遍；中心扩展利用了状态链「一旦失败、外层全失败」的提前终止；双指针上界剪枝是「证明剩下状态不值得搜，直接跳过」；而马拉车是「复用已经算过的镜像信息」，把时间真正压到 O(n)。







