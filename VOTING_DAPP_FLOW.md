# 投票 dApp 完整流程详解

## 概览：角色、账户、指令

本文档详细说明从创建投票到完成投票的全流程，包括涉及的角色、账户类型、指令调用、以及每个步骤中的数据变化。

---

## 📌 第一部分：核心角色与账户类型

### 核心角色
1. **投票创建者（Poll Creator / Owner）**
   - 首先创建 poll（投票主题）
   - 唯一有权限添加候选人的人
   - 未来可关闭 poll 并回收 lamports
   - 通常是 dApp 管理员或某个组织

2. **竞选者管理员（Candidate Manager）**
   - 由 Owner 扮演（可选）
   - 代表创建候选人账户
   - 实际上就是 Owner（初始设计）

3. **投票者（Voters）**
   - 任何持有 SOL 且签署交易的人
   - 每个投票者在每个 poll 中只能投一次
   - 通过创建 VoterRecord 来记录投票

### 区块链账户类型（PDA）

| 账户名 | 说明 | Seeds | 创建者 | 存储数据 |
|------|------|-------|-------|---------|
| **PollAccount** | 投票主题 | `[b"poll", poll_id]` | Owner | 题目名、描述、时间窗、候选总数、owner |
| **CandidateAccount** | 竞选人选项 | `[b"candidate", poll_id, candidate_name]` | Owner | 候选名称、得票数 |
| **VoterRecord** | 投票者记录 | `[b"voter", poll_id, voter_pubkey]` | Voter | 投票者地址、投票 ID、投票给谁、时间戳 |

---

## 🚀 第二部分：完整流程（3 个阶段）

### 🔴 阶段 1：创建投票（Poll Creation）

#### 步骤 1.1：Owner 发起 `initialize_poll` 指令

```
┌─────────────────────────────────────────────────┐
│ Transaction (signed by Owner)                    │
│                                                  │
│ Instruction: initialize_poll                    │
│   Input Parameters:                              │
│   - poll_id: u64 (例如: 1001)                   │
│   - start_time: u64 (Unix timestamp)            │
│   - end_time: u64 (Unix timestamp)              │
│   - name: String (例如: "Best Solana Wallet")   │
│   - description: String                         │
└─────────────────────────────────────────────────┘
```

#### 步骤 1.2：Anchor 程序执行

程序执行流程（Rust 端）：

```rust
pub fn initialize_poll(
    ctx: Context<InitializePoll>,  // 包含所有必需账户
    _poll_id: u64,
    start_time: u64,
    end_time: u64,
    name: String,
    description: String,
) -> Result<()> {
    let poll = &mut ctx.accounts.poll_account;
    
    // 1. 权限检查：signer 就是 owner
    poll.owner = ctx.accounts.signer.key();
    
    // 2. 验证输入
    require!(end_time > start_time, ErrorCode::InvalidTimeRange);
    require!(name.as_bytes().len() <= 32, ErrorCode::PollNameTooLong);
    require!(description.as_bytes().len() <= 280, ErrorCode::DescriptionTooLong);
    
    // 3. 初始化 poll 数据
    poll.poll_name = name;
    poll.poll_description = description;
    poll.poll_voting_start = start_time;
    poll.poll_voting_end = end_time;
    poll.poll_option_index = 0;  // 候选人计数器，从 0 开始
    
    msg!("Poll initialized: id={}", _poll_id);
    Ok(())
}
```

#### 步骤 1.3：Anchor Accounts 结构（发生了什么）

```rust
#[derive(Accounts)]
#[instruction(poll_id: u64)]
pub struct InitializePoll<'info> {
    #[account(mut)]
    pub signer: Signer<'info>,  // Owner（同时是 payer）
    
    // Anchor 自动创建这个 PDA 账户
    #[account(
        init,                                    // 创建新账户
        payer = signer,                         // Owner 付费
        space = 8 + PollAccount::INIT_SPACE,    // 分配空间
        seeds = [b"poll", poll_id.to_le_bytes()],  // 确定性 PDA 地址
        bump
    )]
    pub poll_account: Account<'info, PollAccount>,
    
    pub system_program: Program<'info, System>,  // Solana 系统程序
}
```

**Anchor 自动做了什么？**
- ✅ 验证 `signer` 的签名
- ✅ 计算 PollAccount 的 PDA 地址（使用 seeds）
- ✅ 调用系统程序 `CreateAccount` 分配空间
- ✅ 从 signer 账户转账 lamports 支付 rent（押金）
- ✅ 反序列化/初始化账户数据区

#### 步骤 1.4：账户创建结果

```
链上状态变化：

创建前：
┌──────────────────┐
│  Owner Wallet    │
│  Balance: 100 SOL│
└──────────────────┘

创建后：
┌──────────────────┐          ┌─────────────────────────┐
│  Owner Wallet    │          │  PollAccount (PDA)      │
│  Balance: 99.9   │  Pays    │  owner: Owner.pubkey    │
│  SOL             │ ------→  │  poll_name: "..."       │
│                  │ 0.1 SOL  │  poll_voting_start: ... │
└──────────────────┘  (rent)  │  poll_voting_end: ...   │
                               │  poll_option_index: 0   │
                               └─────────────────────────┘
```

**PollAccount 的 PDA 地址计算**（确定性的）：
```
poll_pda = PublicKey.findProgramAddressSync(
  [
    Buffer.from("poll"),           // 前缀
    pollId.toBuffer('le', 8)       // 8 字节 little-endian poll_id
  ],
  votingProgramId
)
```

---

### 🟢 阶段 2：添加候选人（Add Candidates）

#### 步骤 2.1：Owner 发起 `initialize_candidate` 指令

```
┌──────────────────────────────────────────────────────────────┐
│ Transaction (signed by Owner)                                 │
│                                                                │
│ Instruction: initialize_candidate                             │
│   Input Parameters:                                            │
│   - poll_id: u64 (例如: 1001，必须是已存在的 poll)           │
│   - candidate: String (例如: "Phantom Wallet")               │
│                                                                │
│ Accounts Passed:                                              │
│   - owner: Signer (Owner 必须签名)                           │
│   - poll_account: 自动推导（通过 seeds）                     │
│   - candidate_account: 新建（通过 seeds）                    │
└──────────────────────────────────────────────────────────────┘
```

#### 步骤 2.2：权限检查与 Anchor Accounts 结构

```rust
#[derive(Accounts)]
#[instruction(_poll_id: u64, candidate: String)]
pub struct InitializeCandidate<'info> {
    // Owner 必须作为签名者
    #[account(mut)]
    pub owner: Signer<'info>,
    
    // 通过 has_one = owner 进行权限检查
    #[account(
        mut,
        has_one = owner,  // ← Anchor 验证：poll_account.owner == owner.pubkey
        seeds = [b"poll", _poll_id.to_le_bytes()],  // 自动推导 poll_account
        bump
    )]
    pub poll_account: Account<'info, PollAccount>,
    
    // 创建新的候选人账户
    #[account(
        init,
        payer = owner,  // Owner 支付候选账户的 rent
        space = 8 + CandidateAccount::INIT_SPACE,
        seeds = [b"candidate", _poll_id.to_le_bytes(), candidate.as_ref()],
        bump
    )]
    pub candidate_account: Account<'info, CandidateAccount>,
    
    pub system_program: Program<'info, System>,
}
```

**权限检查原理**：
- `has_one = owner` 让 Anchor 在运行时检查：
  ```
  if poll_account.owner != owner.pubkey {
    return Err(ConstraintHasOne);  // 拒绝非 owner
  }
  ```
- 这是 Anchor 的内置安全机制，无需手动写检查代码

#### 步骤 2.3：程序执行

```rust
pub fn initialize_candidate(
    ctx: Context<InitializeCandidate>,
    _poll_id: u64,
    candidate: String,
) -> Result<()> {
    // 验证候选名称长度
    require!(candidate.as_bytes().len() <= 32, ErrorCode::CandidateNameTooLong);
    
    // 初始化候选账户
    ctx.accounts.candidate_account.candidate_name = candidate.clone();
    ctx.accounts.candidate_account.candidate_votes = 0;
    
    // 增加 poll 的候选人计数器
    ctx.accounts.poll_account.poll_option_index += 1;
    
    msg!("Candidate initialized: {}", candidate);
    Ok(())
}
```

#### 步骤 2.4：多个候选人的结果

```
添加候选后的链上状态：

┌─────────────────────────────────────────────┐
│  PollAccount (PDA)                          │
│  owner: Owner.pubkey                        │
│  poll_name: "Best Solana Wallet"           │
│  poll_option_index: 2  ← 已有 2 个候选      │
└─────────────────────────────────────────────┘
        ↓                       ↓
┌──────────────────────┐  ┌──────────────────────┐
│ CandidateAccount #1  │  │ CandidateAccount #2  │
│ name: "Phantom"      │  │ name: "Magic Eden"   │
│ votes: 0             │  │ votes: 0             │
└──────────────────────┘  └──────────────────────┘

CandidateAccount PDA 地址（确定性）：
candidate1_pda = findProgramAddressSync(
  [b"candidate", poll_id_bytes, "Phantom"],
  programId
)
```

---

### 🔵 阶段 3：投票（Voting）

#### 步骤 3.1：Voter 发起 `vote` 指令

```
┌──────────────────────────────────────────────────────────┐
│ Transaction (signed by Voter1)                            │
│                                                            │
│ Instruction: vote                                         │
│   Input Parameters:                                        │
│   - poll_id: u64 (投票给哪个 poll)                       │
│   - candidate: String (投票给哪个候选人)                 │
│                                                            │
│ 例子：Voter1 投票给 Phantom                              │
└──────────────────────────────────────────────────────────┘
```

#### 步骤 3.2：Vote 的 Accounts 结构（关键）

```rust
#[derive(Accounts)]
#[instruction(poll_id: u64, candidate: String)]
pub struct Vote<'info> {
    #[account(mut)]
    pub signer: Signer<'info>,  // Voter1
    
    #[account(mut, seeds = [b"poll", poll_id.to_le_bytes()], bump)]
    pub poll_account: Account<'info, PollAccount>,  // 自动推导（检查投票窗口）
    
    #[account(mut, seeds = [b"candidate", poll_id.to_le_bytes(), candidate.as_ref()], bump)]
    pub candidate_account: Account<'info, CandidateAccount>,  // 自动推导（增加票数）
    
    // ← 关键：防止重复投票的 VoterRecord PDA
    #[account(
        init,  // 第一次投票时创建
        payer = signer,
        space = 8 + VoterRecord::INIT_SPACE,
        seeds = [b"voter", poll_id.to_le_bytes(), signer.key().as_ref()],
        bump
    )]
    pub voter_record: Account<'info, VoterRecord>,
    
    pub system_program: Program<'info, System>,
}
```

**为什么需要 VoterRecord？**
- 每个 Voter + Poll 组合有唯一的 PDA 地址
- 第一次投票时，`init` 创建 VoterRecord 账户
- 第二次投票时，VoterRecord 已存在，`init` 约束失败 → **交易被拒绝**

#### 步骤 3.3：Vote 指令逻辑

```rust
pub fn vote(
    ctx: Context<Vote>,
    _poll_id: u64,
    _candidate: String,
) -> Result<()> {
    let current_time = Clock::get()?.unix_timestamp;
    
    // 验证投票时间窗口
    if current_time > (ctx.accounts.poll_account.poll_voting_end as i64) {
        return Err(ErrorCode::VotingEnded.into());
    }
    if current_time <= (ctx.accounts.poll_account.poll_voting_start as i64) {
        return Err(ErrorCode::VotingNotStarted.into());
    }
    
    // 记录投票者信息（用于审计）
    ctx.accounts.voter_record.voter = ctx.accounts.signer.key();
    ctx.accounts.voter_record.poll_id = _poll_id;
    ctx.accounts.voter_record.voted_for = _candidate.clone();
    ctx.accounts.voter_record.timestamp = current_time;
    
    // 增加候选人的票数
    ctx.accounts.candidate_account.candidate_votes += 1;
    
    msg!("Vote recorded: voter={}, voted_for={}", 
         ctx.accounts.signer.key(), _candidate);
    Ok(())
}
```

#### 步骤 3.4：投票过程中的账户变化

**Voter1 的第一次投票：**

```
投票前：
┌──────────────────────────────┐
│  Phantom CandidateAccount    │
│  candidate_name: "Phantom"   │
│  candidate_votes: 0          │
└──────────────────────────────┘

投票中（transaction）：
1. Anchor 检查 voter_record PDA 是否存在
   → 不存在 ✓，所以 init 成功
2. Anchor 创建 VoterRecord PDA
3. 程序记录投票信息到 VoterRecord
4. 增加 Phantom 的票数

投票后：
┌──────────────────────────────┐
│  Phantom CandidateAccount    │
│  candidate_name: "Phantom"   │
│  candidate_votes: 1          │ ← 票数 +1
└──────────────────────────────┘

同时创建：
┌──────────────────────────────────────────┐
│  VoterRecord (PDA)                       │
│  voter: Voter1.pubkey                    │
│  poll_id: 1001                           │
│  voted_for: "Phantom"                    │
│  timestamp: 1699862400 (UTC)             │
└──────────────────────────────────────────┘

VoterRecord PDA 地址：
voter_record_pda = findProgramAddressSync(
  [b"voter", poll_id_bytes, Voter1.pubkey_bytes],
  programId
)
```

**Voter1 尝试第二次投票（相同候选人或不同候选人都失败）：**

```
投票前检查：
VoterRecord PDA 已存在 ✗

程序尝试 init voter_record 账户：
⚠️  init 约束失败：
    "Allocate: account ... already in use"
    或 "ConstraintInit error"

交易被拒绝 ❌

结果：
- Candidate_votes 不变
- VoterRecord 不变
- Voter1 的投票记录保持为第一次的选择
```

**Voter2 投票给 Magic Eden：**

```
VoterRecord2 PDA 地址（不同的 voter）：
voter_record2_pda = findProgramAddressSync(
  [b"voter", poll_id_bytes, Voter2.pubkey_bytes],
  programId
)

结果：
┌──────────────────────────────┐  ┌──────────────────────────┐
│ Phantom CandidateAccount     │  │ Magic Eden CandidateAccount │
│ candidate_votes: 1           │  │ candidate_votes: 1       │
└──────────────────────────────┘  └──────────────────────────┘

创建：
┌──────────────────────────────────────────┐
│  VoterRecord2 (PDA)                      │
│  voter: Voter2.pubkey                    │
│  poll_id: 1001                           │
│  voted_for: "Magic Eden"                 │
│  timestamp: 1699862410 (UTC)             │
└──────────────────────────────────────────┘
```

---

## 🏗️ 第三部分：完整架构图

### 全流程图（从创建到投票完成）

```
time ──────────────────────────────────────────────────────────→

     Phase 1: Poll Creation      Phase 2: Add Candidates   Phase 3: Voting
     ─────────────────────────   ────────────────────────  ────────────────

T1   Owner calls                 
     initialize_poll
     ↓
     Anchor verifies:
     - signer (Owner)
     - payer (Owner)
     ↓
     ✅ Create PollAccount PDA
        owner: Owner
        poll_name: "Best Wallet"
        poll_option_index: 0

T2                              Owner calls
                               initialize_candidate 
                               ("Phantom")
                               ↓
                               Anchor verifies:
                               - has_one = owner ✓
                               ↓
                               ✅ Create CandidateAccount1
                               ✅ poll_option_index: 1

T3                              Owner calls
                               initialize_candidate 
                               ("Magic Eden")
                               ↓
                               ✅ Create CandidateAccount2
                               ✅ poll_option_index: 2

T4                                                        Voter1 calls vote
                                                         (candidate="Phantom")
                                                         ↓
                                                         ✅ Create VoterRecord1
                                                         ✅ Phantom.votes: 1
                                                         ✅ poll time ✓

T5                                                        Voter2 calls vote
                                                         (candidate="Magic Eden")
                                                         ↓
                                                         ✅ Create VoterRecord2
                                                         ✅ Magic Eden.votes: 1
                                                         ✅ poll time ✓

T6                                                        Voter1 tries vote again
                                                         ↓
                                                         ❌ VoterRecord1 exists
                                                         ❌ init constraint fails
                                                         ❌ Transaction rejected

T7   (投票窗口结束)                                        No more votes accepted
                                                         VotingEnded error
```

### 账户关系树

```
                          ┌─────────────────────┐
                          │   Solana Ledger     │
                          └──────────┬──────────┘
                                     │
                   ┌─────────────────┼─────────────────┐
                   │                 │                 │
            ┌──────▼─────┐    ┌──────▼──────┐   ┌─────▼──────┐
            │ Owner Wallet│    │ Voter1      │   │ Voter2     │
            │ (Keypair)   │    │ Wallet      │   │ Wallet     │
            │ Balance: SOL│    │ (Keypair)   │   │ (Keypair)  │
            └──────┬──────┘    └─────────────┘   └────────────┘
                   │
            ┌──────▼──────────────────────────────────────┐
            │ PollAccount (PDA)                           │
            │ Seed: [b"poll", poll_id]                   │
            │ - owner: Owner.pubkey                      │
            │ - poll_name: String                        │
            │ - poll_voting_start: u64                   │
            │ - poll_voting_end: u64                     │
            │ - poll_option_index: u64 (候选总数)        │
            └──────┬───────────────────────────────────┬─┘
                   │                                   │
         ┌─────────▼──────────┐          ┌────────────▼──────────┐
         │ CandidateAccount1  │          │ CandidateAccount2     │
         │ Seed: [b"candidate"│          │ Seed: [b"candidate"   │
         │        poll_id,    │          │        poll_id,        │
         │        "Phantom"]  │          │        "Magic Eden"]   │
         │ - name: "Phantom"  │          │ - name: "Magic Eden"   │
         │ - votes: 1         │          │ - votes: 1            │
         └────────────────────┘          └───────────────────────┘
                   ▲                                  ▲
                   │                                  │
         ┌─────────┴──────────┐          ┌───────────┴──────────┐
         │ VoterRecord1 (PDA) │          │ VoterRecord2 (PDA)   │
         │ Seed: [b"voter"    │          │ Seed: [b"voter"      │
         │        poll_id,    │          │        poll_id,       │
         │        Voter1.key] │          │        Voter2.key]    │
         │ - voter: V1.key    │          │ - voter: V2.key       │
         │ - voted_for:"Phan" │          │ - voted_for:"Magic"   │
         │ - timestamp: T4    │          │ - timestamp: T5       │
         └────────────────────┘          └───────────────────────┘
```

---

## 💰 第四部分：账户费用（Lamports）与 Rent

### Rent 计算（Solana 机制）

每个账户占用链上空间，需要支付 rent（保证金）。

```
PollAccount Rent：
  - 8 字节 discriminator
  + 32 字节 owner (Pubkey)
  + 4 + 32 字节 poll_name (String, max 32)
  + 4 + 280 字节 poll_description (String, max 280)
  + 8 字节 poll_voting_start (u64)
  + 8 字节 poll_voting_end (u64)
  + 8 字节 poll_option_index (u64)
  ─────────────────
  总计: 384 字节
  
  Rent 成本 ≈ 0.002 SOL / year (Solana 标准)

CandidateAccount Rent：
  - 8 字节 discriminator
  + 4 + 32 字节 candidate_name
  + 8 字节 candidate_votes
  ─────────────────
  总计: 52 字节
  
  Rent 成本 ≈ 0.0005 SOL / year

VoterRecord Rent：
  - 8 字节 discriminator
  + 32 字节 voter (Pubkey)
  + 8 字节 poll_id (u64)
  + 4 + 32 字节 voted_for (String)
  + 8 字节 timestamp (i64)
  ─────────────────
  总计: 92 字节
  
  Rent 成本 ≈ 0.001 SOL / year
```

### 典型的投票 dApp 成本示例

```
场景：创建 1 个 poll，2 个候选人，10 个投票者

初始化成本：
1. PollAccount:        0.002 SOL
2. CandidateAccount1:  0.0005 SOL
3. CandidateAccount2:  0.0005 SOL
─────────────────────
小计                   0.003 SOL

投票成本（10 个投票者）：
10 × VoterRecord:      0.01 SOL (10 × 0.001)
─────────────────────
总计                   0.013 SOL ≈ $0.13（按 $10/SOL）

Owner 支付所有费用。投票者不支付（费用由 Owner 的 payer 账户支付）。
```

---

## 🔐 第五部分：权限检查与安全机制

### 权限层级

```
┌─────────────────────────────────────────────────────┐
│ Initialize Poll (任何人可以创建？)                   │
│ ✅ 是：任何人可以是 poll owner                      │
│ 🔒 单点权限：signer = owner                         │
└─────────────────────────────────────────────────────┘
         ↓
┌─────────────────────────────────────────────────────┐
│ Initialize Candidate (只有 owner 可以)               │
│ 🔒 权限检查：has_one = owner                        │
│    程序验证：poll_account.owner == signer.pubkey    │
│    失败结果：ConstraintHasOne error                 │
└─────────────────────────────────────────────────────┘
         ↓
┌─────────────────────────────────────────────────────┐
│ Vote (任何人可以投票)                                │
│ ✅ 是：任何持有 SOL 的人                             │
│ 🔒 重复投票防护：VoterRecord PDA 唯一性             │
│    - PDA seeds 包含 voter 的 pubkey                │
│    - 相同 (poll_id, voter) 对应唯一 PDA 地址       │
│    - 第二次投票时 init 失败                        │
└─────────────────────────────────────────────────────┘
```

### 验证流程

```
initialize_candidate 的完整验证：

1. TS 客户端发送 tx，签名者是 Voter1（假设不是 owner）
   ↓
2. Anchor 提取 poll_account 的 seeds 参数
   poll_account_address = findProgramAddressSync([b"poll", poll_id])
   ↓
3. Anchor 从链上获取 poll_account 数据
   fetched_owner = poll_account.owner
   ↓
4. Anchor 检查 has_one = owner 约束
   if (fetched_owner != accounts.owner.pubkey) {
       return ConstraintHasOne error ✗
   }
   ↓
5. 如果 signer 不是 owner（Voter1），则约束失败
   ❌ Transaction rejected
   ❌ "Constraint failed: has_one"

6. 如果 signer 是 owner（Owner），则约束成功
   ✅ Transaction proceeds
```

---

## 📊 第六部分：数据流示例

### 完整的交易链

```
Timeline 示例：

T = 2024-01-01 10:00:00
├─ Owner 创建 Poll #1001 "最佳钱包投票"
│  ├─ start_time: 2024-01-01 10:00:00
│  ├─ end_time: 2024-01-01 18:00:00
│  └─ owner: Alice.pubkey
│
├─ Alice 添加候选 "Phantom"
│  └─ CandidateAccount1 created, votes = 0
│
├─ Alice 添加候选 "Magic Eden"
│  └─ CandidateAccount2 created, votes = 0
│
├─ 10:15 Bob 投票给 Phantom
│  ├─ VoterRecord1 创建
│  ├─ CandidateAccount1.votes = 1
│  └─ vote 数据: {voter: Bob, poll_id: 1001, voted_for: "Phantom"}
│
├─ 10:30 Carol 投票给 Magic Eden
│  ├─ VoterRecord2 创建
│  ├─ CandidateAccount2.votes = 1
│  └─ vote 数据: {voter: Carol, poll_id: 1001, voted_for: "Magic Eden"}
│
├─ 10:45 David 投票给 Phantom
│  ├─ VoterRecord3 创建
│  ├─ CandidateAccount1.votes = 2
│  └─ vote 数据: {voter: David, poll_id: 1001, voted_for: "Phantom"}
│
├─ 11:00 Bob 尝试再投一次
│  ├─ VoterRecord1 已存在 ✓
│  ├─ init 约束失败 ✗
│  └─ Transaction rejected: "already in use"
│
└─ 18:00 投票期结束
   └─ 任何新投票都会被拒绝：VotingEnded error

最终结果：
  Phantom:     2 票 (Bob, David)
  Magic Eden:  1 票 (Carol)
```

---

## 🎯 第七部分：关键概念总结

### 1. PDA（Program Derived Address）
- **确定性**：相同 seeds 总是推导出相同地址
- **安全**：Solana 系统保证只有该程序可以为该 PDA 签名
- **好处**：可以在 TX 发出前计算账户地址，无需预先从链上获取

### 2. Anchor 的 `has_one` 约束
- **用途**：验证关系型数据完整性
- **机制**：检查 account 字段值与传入账户的 pubkey 是否相同
- **安全性**：防止冒充（冒充者 pubkey 不会与存储的 owner 匹配）

### 3. VoterRecord 的 Seeds 设计
- **Uniqueness**：`[b"voter", poll_id, voter_pubkey]` 三元组唯一
- **防重复投票**：相同 (poll, voter) 对应唯一 PDA
- **审计**：可查询某投票者在某 poll 中的投票记录

### 4. 账户所有权与成本
- **Owner 支付**：所有创建的账户费用由 owner 的钱包支付
- **Rent 押金**：账户保持链上需要支付 rent，关闭账户可回收
- **Lamports**：Solana 的最小单位（1 SOL = 10^9 lamports）

### 5. 交易的原子性
- **全部成功或全部失败**：TX 中的所有指令要么都执行，要么都不执行
- **约束检查在 TX 启动前进行**：如果账户不符合约束，TX 立即被拒绝
- **无中间状态**：投票不会部分成功

---

## 🔚 总结流程

```
┌──────────────────┐
│  Poll Creator    │ (Owner)
│  (e.g., Alice)   │
└────────┬─────────┘
         │
         │ 1. initialize_poll
         ▼
    ┌─────────────┐
    │ PollAccount │
    │ (owner=A)   │
    └────────┬────┘
             │
      ┌──────┴──────┐
      │             │
      │ 2. initialize_candidate (Owner only)
      │             │
      ▼             ▼
  ┌──────────┐  ┌──────────┐
  │Candidate1│  │Candidate2│
  │votes: 0  │  │votes: 0  │
  └──────┬───┘  └──────┬───┘
         │             │
         │ 3. vote (Anyone can vote once per poll)
         │             │
    ┌────▼─────────────▼────┐
    │ Voter1 → Candidate1   │ (VoterRecord created)
    │ Voter2 → Candidate2   │ (VoterRecord created)
    │ Voter1 → ??? (fails)   │ (VoterRecord already exists)
    └─────────────────────────┘
         │
    ┌────▼────────┐
    │ Vote Count  │
    │ C1: 1 vote  │
    │ C2: 1 vote  │
    └─────────────┘
```

---

## 📝 代码对应关系

| 流程阶段 | Rust 函数 | TS 方法 | 关键账户 |
|--------|---------|-------|--------|
| 创建投票 | `initialize_poll` | `.initializePoll()` | PollAccount |
| 添加候选 | `initialize_candidate` | `.initializeCandidate()` | CandidateAccount |
| 投票 | `vote` | `.vote()` | VoterRecord, CandidateAccount |

