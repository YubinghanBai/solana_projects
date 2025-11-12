# 投票 dApp 快速流程图

## 简化版流程（1 分钟掌握）

```
步骤 1️⃣：Owner 创建投票（初始化）
─────────────────────────────────
Owner (Alice)
  │
  └─→ initialize_poll(poll_id=1001, "Best Wallet", ...)
      │
      ├─ Anchor 创建 PollAccount PDA
      │  Seeds: [b"poll", 1001]
      │  数据: { owner: Alice, name: "Best Wallet", ... }
      │
      └─ Owner 支付 rent ≈ 0.002 SOL


步骤 2️⃣：Owner 添加候选人（受权限限制）
──────────────────────────────────────
Owner (Alice) ✅ 可以
  │
  └─→ initialize_candidate(poll_id=1001, candidate="Phantom")
      │
      ├─ Anchor 检查 has_one = owner
      │  验证: poll.owner == Alice.pubkey ✓
      │
      ├─ 创建 CandidateAccount PDA
      │  Seeds: [b"candidate", 1001, "Phantom"]
      │  数据: { name: "Phantom", votes: 0 }
      │
      └─ Owner 支付 rent ≈ 0.0005 SOL

Other Voter (Bob) ❌ 不可以
  │
  └─→ initialize_candidate(poll_id=1001, candidate="MetaMask")
      │
      ├─ Anchor 检查 has_one = owner
      │  验证: poll.owner == Bob.pubkey ✗
      │
      └─ ❌ Transaction rejected: ConstraintHasOne


步骤 3️⃣：任何人投票（但每人只能投一次）
──────────────────────────────────────
Voter1 (Bob) 投票给 "Phantom"
  │
  └─→ vote(poll_id=1001, candidate="Phantom")
      │
      ├─ Anchor 检查投票时间窗 ✓
      │
      ├─ 尝试创建 VoterRecord PDA
      │  Seeds: [b"voter", 1001, Bob.pubkey]
      │  (这是第一次投票 → PDA 不存在 → init 成功 ✓)
      │
      ├─ 保存投票信息
      │  { voter: Bob, poll_id: 1001, voted_for: "Phantom" }
      │
      ├─ CandidateAccount: votes += 1 (Phantom: 0→1)
      │
      └─ Bob 支付 rent ≈ 0.001 SOL


Voter1 (Bob) 再次尝试投票给 "Magic Eden"
  │
  └─→ vote(poll_id=1001, candidate="Magic Eden")
      │
      ├─ Anchor 尝试创建 VoterRecord PDA
      │  Seeds: [b"voter", 1001, Bob.pubkey]
      │  (相同的 voter + poll_id → 相同 PDA 地址 → PDA 已存在 ✗)
      │
      ├─ init 约束失败
      │
      └─ ❌ Transaction rejected: "account already in use"


Voter2 (Carol) 投票给 "Magic Eden"
  │
  └─→ vote(poll_id=1001, candidate="Magic Eden")
      │
      ├─ 创建不同的 VoterRecord PDA
      │  Seeds: [b"voter", 1001, Carol.pubkey]  ← Carol.pubkey ≠ Bob.pubkey
      │  (不同的 voter → 不同 PDA 地址 → 创建成功 ✓)
      │
      ├─ 保存投票信息
      │  { voter: Carol, poll_id: 1001, voted_for: "Magic Eden" }
      │
      ├─ CandidateAccount: votes += 1 (Magic Eden: 0→1)
      │
      └─ Carol 支付 rent ≈ 0.001 SOL
```

---

## 链上账户最终状态

```
链上状态（投票完成后）：

PollAccount (地址确定）
├─ owner: Alice
├─ poll_name: "Best Wallet"
├─ poll_option_index: 2  ← 2 个候选
├─ poll_voting_start: T1
└─ poll_voting_end: T2

CandidateAccount #1 (Phantom)
├─ candidate_name: "Phantom"
├─ candidate_votes: 1  ← Bob 投票
└─ (地址由 poll_id + "Phantom" 决定)

CandidateAccount #2 (Magic Eden)
├─ candidate_name: "Magic Eden"
├─ candidate_votes: 1  ← Carol 投票
└─ (地址由 poll_id + "Magic Eden" 决定)

VoterRecord #1 (Bob)
├─ voter: Bob.pubkey
├─ poll_id: 1001
├─ voted_for: "Phantom"
├─ timestamp: 2024-01-01 10:15:00
└─ (地址由 poll_id + Bob.pubkey 决定)

VoterRecord #2 (Carol)
├─ voter: Carol.pubkey
├─ poll_id: 1001
├─ voted_for: "Magic Eden"
├─ timestamp: 2024-01-01 10:30:00
└─ (地址由 poll_id + Carol.pubkey 决定)
```

---

## 为什么需要 VoterRecord？

### 问题：如何防止同一个人投票两次？

#### 方案 A（不好）：存储所有投票者的列表
```
CandidateAccount {
  votes: u64,
  voters: Vec<Pubkey>  // 存储所有投票过的人
}

❌ 问题：
  - Vec 的大小是动态的，无法预先分配 space
  - 每次投票都要更新列表，成本高
  - 查询某人是否投过票需要遍历整个列表 O(n)
```

#### 方案 B（✅ 我们用的方案）：VoterRecord PDA
```
VoterRecord (PDA)
│
├─ Seeds: [b"voter", poll_id, voter_pubkey]
│  这使得每个 (poll, voter) 对应唯一的 PDA
│
├─ 第一次投票：init 创建 VoterRecord
├─ 第二次投票：init 失败，因为 PDA 已存在
│
✅ 优点：
  - 空间恒定，不依赖投票数量
  - 验证重复投票只需检查 PDA 是否存在 O(1)
  - 可以审计每个投票者的投票记录
```

---

## 权限检查的三个层级

### 层级 1：创建投票（Poll Creation）
```
任何人都可以创建投票
│
创建者 = Owner
│
权限限制：无（但创建者要付费）
```

### 层级 2：添加候选人（Add Candidates）
```
只有 Poll Owner 可以添加

Anchor 检查机制：has_one = owner
│
程序验证：
  if (poll_account.owner != caller.pubkey) {
    return ConstraintHasOne error
  }
```

### 层级 3：投票（Voting）
```
任何人都可以投票
│
限制：每个人在每个投票中只能投一次

检查机制：VoterRecord PDA 唯一性
│
程序验证：
  尝试 init voter_record PDA
  if (PDA 已存在) {
    init 失败，投票被拒绝
  }
```

---

## 成本示例

```
创建一个投票（2 个候选，100 个投票者）：

初始化成本：
  PollAccount        0.002 SOL
  CandidateAccount1  0.0005 SOL
  CandidateAccount2  0.0005 SOL
  ─────────────────────────────
  小计              0.003 SOL  ($0.03 @ $10/SOL)

投票成本（100 个投票者）：
  100 × VoterRecord  0.1 SOL  ($1 @ $10/SOL)
  ─────────────────────────────
  总计              0.103 SOL  ($1.03 @ $10/SOL)

✅ Owner 支付所有费用
❌ Voter 不支付（费用由 Owner 的账户支付）
```

---

## 可视化：PDA 地址是如何确定的

### Poll PDA
```
pollPDA = findProgramAddressSync(
  [
    Buffer.from("poll"),          // 固定前缀
    pollId.toBuffer('le', 8)      // 8 字节 poll_id（小端序）
  ],
  programId
)

例子：poll_id = 1001
  pollPDA = Hash(["poll", 0xE9030000000000]) (deterministic)
  结果：同一个 poll_id 总是得到同一个地址
```

### Candidate PDA
```
candidatePDA = findProgramAddressSync(
  [
    Buffer.from("candidate"),
    pollId.toBuffer('le', 8),
    Buffer.from(candidateName)
  ],
  programId
)

例子：poll_id=1001, name="Phantom"
  candidatePDA = Hash(["candidate", 0xE903..., "Phantom"])
  结果：同一个 (poll_id, name) 对总是得到同一个地址
```

### Voter PDA
```
voterPDA = findProgramAddressSync(
  [
    Buffer.from("voter"),
    pollId.toBuffer('le', 8),
    voterPublicKey.toBuffer()     // 32 字节 voter 的 pubkey
  ],
  programId
)

例子：poll_id=1001, voter=Bob
  voterPDA = Hash(["voter", 0xE903..., Bob.pubkey])
  结果：同一个 (poll_id, voter) 对总是得到同一个地址
         不同的 voter 得到不同的 PDA
```

---

## 交易流程（从 TS 客户端角度）

```typescript
// 步骤 1：初始化投票
await votingProgram.methods
  .initializePoll(
    pollId,           // 1001
    startTime,        // Unix timestamp
    endTime,          // Unix timestamp
    "Best Wallet",    // 名字
    "Choose best"     // 描述
  )
  .rpc();            // 发送交易并等待确认

// 步骤 2：添加候选
await votingProgram.methods
  .initializeCandidate(pollId, "Phantom")
  .rpc();

await votingProgram.methods
  .initializeCandidate(pollId, "Magic Eden")
  .rpc();

// 步骤 3：投票
await votingProgram.methods
  .vote(pollId, "Phantom")
  .rpc();

// 步骤 4：第二次投票会失败
try {
  await votingProgram.methods
    .vote(pollId, "Magic Eden")
    .rpc();
} catch (e) {
  console.log("❌ 投票失败：", e.message);
  // "already in use" 或 "constraint" 错误
}
```

---

## 总结：三个关键问题

### Q1：为什么 Owner 要支付所有费用？
A：因为在 Accounts 结构中，所有 `init` 指令的 `payer` 都指向 Owner。
   ```rust
   #[account(init, payer = owner, ...)]  // Owner 付费
   pub candidate_account: Account<'info, CandidateAccount>,
   ```

### Q2：为什么只有 Owner 能添加候选人？
A：因为使用了 `has_one = owner` 约束，Anchor 在运行时检查。
   ```rust
   #[account(mut, has_one = owner)]  // Anchor 自动检查
   pub poll_account: Account<'info, PollAccount>,
   ```

### Q3：为什么同一个人不能投票两次？
A：因为 VoterRecord PDA 是由 (poll_id, voter_pubkey) 确定的。
   第一次投票时创建 PDA，第二次投票时 PDA 已存在，`init` 约束失败。
   ```rust
   #[account(
     init,
     seeds = [b"voter", poll_id, signer.key()],  // 唯一性
     ...
   )]
   pub voter_record: Account<'info, VoterRecord>,
   ```

