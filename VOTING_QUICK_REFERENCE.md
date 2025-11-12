# 投票 dApp 核心流程（超级简化版）

## 一张图说明全部

```
┌───────────────────────────────────────────────────────────────┐
│                      投票 dApp 完整流程                        │
└───────────────────────────────────────────────────────────────┘

                        PHASE 1: 初始化
                        ─────────────

                          Owner (Alice)
                             │
                    .initializePoll()
                             │
                    ┌────────▼────────┐
                    │  PollAccount    │
                    │  owner: Alice   │
                    │  name: "Best"   │
                    │  votes: 0       │
                    └────────┬────────┘
                             │


                        PHASE 2: 添加选项
                        ──────────────────

        Alice (Owner✓)              Bob (Voter✗)
             │                           │
    .initializeCandidate()      .initializeCandidate()
             │                           │
        ✅ 成功                   ❌ 被拒绝
             │                   (ConstraintHasOne)
    ┌────────┴────────┐                 │
    │                 │                 │
  Phantom         Magic Eden       (失败)
  votes: 0        votes: 0
    │                 │
    └────────┬────────┘
             │


                        PHASE 3: 投票
                        ────────────

    Bob 投给 Phantom    Carol 投给 Magic    David 投给 Phantom
          │                    │                    │
     .vote()               .vote()                .vote()
          │                    │                    │
    VoterRecord1         VoterRecord2          VoterRecord3
    (Bob 记录)            (Carol 记录)         (David 记录)
          │                    │                    │
    ✅ 成功(1/1)         ✅ 成功(1/1)         ✅ 成功(2/2)
          │                    │                    │
          └────────┬───────────┴────────┬───────────┘
                   │                    │
              Phantom: 2票          Magic: 1票


    Bob 再投 Magic Eden
          │
     .vote()
          │
    VoterRecord1 已存在(seeds: voter+poll_id+Bob.key)
          │
    ❌ 失败 (account already in use)
```

---

## 关键代码片段对应

### Rust 中的权限检查

```rust
// 只有 Owner 能添加候选
#[derive(Accounts)]
pub struct InitializeCandidate<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(mut, has_one = owner)]  // ← 权限在这里
    pub poll_account: Account<'info, PollAccount>,
    // ...
}
```

### Rust 中的防重复投票

```rust
#[derive(Accounts)]
pub struct Vote<'info> {
    pub signer: Signer<'info>,

    #[account(init, seeds = [b"voter", poll_id, signer.key()], bump)]
    pub voter_record: Account<'info, VoterRecord>,  // ← 防重复在这里
    // ...
}
```

### TypeScript 中的调用

```typescript
// 创建投票
await votingProgram.methods.initializePoll(1001, start, end, "Best", "desc").rpc();

// 添加选项（只有 Owner）
await votingProgram.methods.initializeCandidate(1001, "Phantom").rpc();

// 投票（任何人，但只能投一次）
await votingProgram.methods.vote(1001, "Phantom").rpc();
```

---

## 账户存储的数据结构

```rust
// 投票主题
PollAccount {
    owner: Pubkey,                    // Owner 的地址
    poll_name: String,                // 题目（max 32 bytes）
    poll_description: String,         // 描述（max 280 bytes）
    poll_voting_start: u64,           // 开始时间
    poll_voting_end: u64,             // 结束时间
    poll_option_index: u64,           // 候选数计数
}

// 候选人选项
CandidateAccount {
    candidate_name: String,           // 候选名称（max 32 bytes）
    candidate_votes: u64,             // 得票数
}

// 投票者投票记录
VoterRecord {
    voter: Pubkey,                    // 投票者地址
    poll_id: u64,                     // 投票 ID
    voted_for: String,                // 投给谁（max 32 bytes）
    timestamp: i64,                   // 投票时间
}
```

---

## 三个防护机制

### 防护 1：只有 Owner 能添加候选
```
Mechanism: has_one = owner 约束
Check:     poll_account.owner == caller.pubkey
Result:    ✅ Owner ✓ | ❌ Other ✗
```

### 防护 2：只能投票一次
```
Mechanism: VoterRecord PDA 唯一性
Check:     [b"voter", poll_id, voter_pubkey] 对应唯一 PDA
Result:    ✅ 第一次 ✓ | ❌ 第二次 ✗
```

### 防护 3：投票在时间窗内
```
Mechanism: 时间检查
Check:     poll_voting_start ≤ now ≤ poll_voting_end
Result:    ✅ 在时间内 ✓ | ❌ 超出时间 ✗
```

---

## 成本估算（$10/SOL）

```
创建投票（1 poll + 2 candidates）
  └─ $0.03

投票 100 人
  └─ $1.00

总计 $1.03
```

---

## 操作对应表

| 操作 | 函数 | 签名者 | 权限 | 费用 |
|-----|-----|-------|------|------|
| 创建投票 | `initialize_poll` | Owner | 无 | Owner 支付 |
| 添加候选 | `initialize_candidate` | Owner | has_one=owner | Owner 支付 |
| 投票 | `vote` | Voter | VoterRecord 唯一 | Owner 支付* |

*在当前实现中，payer 是 signer，但可以更改。

