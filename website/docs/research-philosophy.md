---
id: research-philosophy
slug: /research-philosophy
title: 研究哲学
description: 用可执行的伪代码表达 Agent 算法，让研究者直接读出实验变量。
---

# 用可执行的伪代码表达 Agent 算法

研究者说，**我想让 Agent 在每一轮都重新制定计划。**

读这两段伪代码，找到它们的区别。

```ts
const plan = await makePlan(history);

while (working) {
  history = await step(history, plan);
}
```

```ts
while (working) {
  const plan = await makePlan(history);
  history = await step(history, plan);
}
```

一行代码移动了位置。读者可以看出算法怎么变了，哪里多了模型调用，还能立刻写出第三种实验，比如只在测试失败后重新规划。

这就是我们希望达到的可读性。TypeScript 已经有变量、函数、循环和条件分支。DSL 只需补上模型、工具和消息操作。

## 让数据结构描述记忆

一次测试输出了一千行日志。第 287 行指出了真正的错误。六次工具调用之后，模型还能看到这一行吗？Agent 还能从历史里找到它吗？

```ts
const context = await session.view(history, turn);
```

`context` 是本轮模型看到的内容。遮盖旧日志后，`history` 里还有原文。

```ts
history = await session.remember(history, turn);
```

`history` 是留给下一轮的消息。想知道一次滚动摘要留下了什么，读它的返回值。

```ts
return [task, summary, ...recent];
```

如果旧日志已经被摘要替换，第 287 行能否影响下一轮，取决于摘要保留了什么。若想让模型重新看到文件，直接把文件放进消息序列。

```ts
return [task, summary, ...files, ...recent];
```

## 让实验组可以并排阅读

同一个循环，只改变模型看见什么、历史保留什么。四组对照可以写在一起。

```ts
const view = maskObservations({ keepLast: 5 });
const remember = rollingSummary;

const conditions = {
  baseline: agent({}),
  mask:     agent({ view }),
  summary:  agent({ remember }),
  both:     agent({ view, remember }),
};
```

运行 `bun examples/context-study.ts`。先比较 `baseline` 和 `mask` 的请求峰值与最终历史长度，再看加入摘要后多了几次模型请求。这个固定轨迹实验展示消息如何流动。研究解题成本和通过率时，让各组独立完成相同的任务，计入所有模型调用，用同一个判分器比较结果。

## 给下一位研究者留下一个容易修改的地方

| 研究问题 | 从哪里开始 |
| --- | --- |
| 换一种上下文策略会怎样？ | 用 [`agent`](./guides/context-study) 把各组并排写出 |
| 如果把规划移进循环呢？ | 用 [`start`](./changing-the-loop) 展开循环，移动那次请求 |
| 摘要中应该保留哪些信息？ | 用 [`compaction`](./guides/write-compaction) 改写消息数组 |

评审一个抽象时，试着改一次算法。读者能否指出改哪一行，预测下一次模型请求会看到什么，并说出额外的成本来自哪里？如果能，代码就已经承担了论文中伪代码的工作。
