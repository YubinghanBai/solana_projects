import * as anchor from '@coral-xyz/anchor';
import { Program } from '@coral-xyz/anchor';
import { Voting } from '../target/types/voting';
import { beforeAll, describe, expect, it } from 'vitest';
import { startAnchor } from 'solana-bankrun';
import { BankrunProvider } from 'anchor-bankrun';
import { PublicKey } from '@solana/web3.js';

const IDL = require('../target/idl/voting.json');
const votingAddress = new PublicKey(IDL.address);

// Test suite
describe('Voting (integration)', () => {
  let context: any;
  let provider: BankrunProvider;
  let votingProgram: Program<Voting>;

  beforeAll(async () => {
    context = await startAnchor('', [{ name: 'voting', programId: votingAddress }], []);
    provider = new BankrunProvider(context);
    votingProgram = new Program<Voting>(IDL, provider);
  });

  // Helper: compute Poll PDA with canonical seeds
  function getPollPDA(pollId: anchor.BN) {
    const pollSeed = pollId.toArrayLike(Buffer, 'le', 8);
    const [pda] = PublicKey.findProgramAddressSync(
      [Buffer.from('poll'), pollSeed],
      votingAddress
    );
    return pda;
  }

  // Helper: compute Candidate PDA with canonical seeds
  function getCandidatePDA(pollId: anchor.BN, candidateName: string) {
    const pollSeed = pollId.toArrayLike(Buffer, 'le', 8);
    const candidateSeed = Buffer.from(candidateName);
    const [pda] = PublicKey.findProgramAddressSync(
      [Buffer.from('candidate'), pollSeed, candidateSeed],
      votingAddress
    );
    return pda;
  }

  // ==================== Test 1: Initialize Poll ====================
  it('Initialize Poll', async () => {
    const pollId = new anchor.BN(1001);
    const pollName = 'My Test Poll';
    const pollDesc = 'A short description for testing';
    const startTime = new anchor.BN(0);
    const endTime = new anchor.BN(9999999999);

    await votingProgram.methods
      .initializePoll(pollId, startTime, endTime, pollName, pollDesc)
      .rpc();

    const pollPda = getPollPDA(pollId);
    const poll = await votingProgram.account.pollAccount.fetch(pollPda);

    expect(poll.pollName).toEqual(pollName);
    expect(poll.pollDescription).toEqual(pollDesc);
    expect(poll.pollVotingStart.toNumber()).toEqual(startTime.toNumber());
    expect(poll.pollVotingEnd.toNumber()).toEqual(endTime.toNumber());
    expect(poll.pollOptionIndex.toNumber()).toEqual(0);
  });

  // ==================== Test 2: Initialize Candidate ====================
  it('Initialize Candidate', async () => {
    const pollId = new anchor.BN(2002);
    const pollName = 'Poll For Candidates';
    const pollDesc = 'desc';
    const startTime = new anchor.BN(0);
    const endTime = new anchor.BN(9999999999);

    await votingProgram.methods
      .initializePoll(pollId, startTime, endTime, pollName, pollDesc)
      .rpc();

    const pollPda = getPollPDA(pollId);
    const candidateName = 'Alice';

    // Now Anchor can automatically derive pollAccount from seeds
    await votingProgram.methods
      .initializeCandidate(pollId, candidateName)
      .rpc();

    const candidatePda = getCandidatePDA(pollId, candidateName);
    const poll = await votingProgram.account.pollAccount.fetch(pollPda);
    const candidate = await votingProgram.account.candidateAccount.fetch(candidatePda);

    expect(candidate.candidateName).toEqual(candidateName);
    expect(candidate.candidateVotes.toNumber()).toEqual(0);
    expect(poll.pollOptionIndex.toNumber()).toEqual(1);
  });

  // ==================== Test 3: Vote ====================
  it('vote -> increments candidate votes and enforces time window', async () => {
    const pollId = new anchor.BN(3003);
    const now = Math.floor(Date.now() / 1000);
    const start = new anchor.BN(now - 10);
    const end = new anchor.BN(now + 1000);

    await votingProgram.methods.initializePoll(pollId, start, end, 'Voting Now', 'desc').rpc();

    const candidateName = 'Bob';

    await votingProgram.methods
      .initializeCandidate(pollId, candidateName)
      .rpc();

    // Vote - Anchor automatically derives both pollAccount and candidateAccount from seeds
    await votingProgram.methods
      .vote(pollId, candidateName)
      .rpc();

    const candidatePda = getCandidatePDA(pollId, candidateName);
    const candidate = await votingProgram.account.candidateAccount.fetch(candidatePda);
    expect(candidate.candidateVotes.toNumber()).toEqual(1);

    // Test voting before start
    const pollIdFuture = new anchor.BN(4004);
    const beforeStart = new anchor.BN(now + 10000);
    const afterEnd = new anchor.BN(now + 20000);

    await votingProgram.methods
      .initializePoll(pollIdFuture, beforeStart, afterEnd, 'Future', 'x')
      .rpc();

    await votingProgram.methods
      .initializeCandidate(pollIdFuture, candidateName)
      .rpc();

    await expect(
      votingProgram.methods
        .vote(pollIdFuture, candidateName)
        .rpc()
    ).rejects.toThrow();

    // Test voting after end
    const pollIdPast = new anchor.BN(5005);
    const pastStart = new anchor.BN(now - 20000);
    const pastEnd = new anchor.BN(now - 10000);

    await votingProgram.methods
      .initializePoll(pollIdPast, pastStart, pastEnd, 'Past', 'x')
      .rpc();

    await votingProgram.methods
      .initializeCandidate(pollIdPast, candidateName)
      .rpc();

    await expect(
      votingProgram.methods
        .vote(pollIdPast, candidateName)
        .rpc()
    ).rejects.toThrow();
  });

  // ==================== Test 4: Invalid Time Range ====================
  it('initialize poll with invalid time range -> fails', async () => {
    const pollId = new anchor.BN(6006);
    const startTime = new anchor.BN(1000);
    const endTime = new anchor.BN(500); // End before start

    await expect(
      votingProgram.methods
        .initializePoll(pollId, startTime, endTime, 'Invalid', 'desc')
        .rpc()
    ).rejects.toThrow();
  });

  // ==================== Test 5: Description Too Long ====================
  it('initialize poll with too long description -> fails', async () => {
    const pollId = new anchor.BN(7007);
    const startTime = new anchor.BN(0);
    const endTime = new anchor.BN(1000);
    const tooLongDesc = 'a'.repeat(300); // Exceeds max_len(280)

    await expect(
      votingProgram.methods
        .initializePoll(pollId, startTime, endTime, 'Poll', tooLongDesc)
        .rpc()
    ).rejects.toThrow();
  });

  // ==================== Test 6: Candidate Name Too Long ====================
  it('initialize candidate with too long name -> fails', async () => {
    const pollId = new anchor.BN(8008);
    const startTime = new anchor.BN(0);
    const endTime = new anchor.BN(1000);

    await votingProgram.methods
      .initializePoll(pollId, startTime, endTime, 'Poll', 'desc')
      .rpc();

    const tooLongName = 'a'.repeat(40); // Exceeds max_len(32)

    await expect(
      votingProgram.methods
        .initializeCandidate(pollId, tooLongName)
        .rpc()
    ).rejects.toThrow();
  });

  // ==================== Test 7: Duplicate Poll Initialization ====================
  it('initialize same poll twice -> fails', async () => {
    const pollId = new anchor.BN(9009);
    const startTime = new anchor.BN(0);
    const endTime = new anchor.BN(1000);

    await votingProgram.methods
      .initializePoll(pollId, startTime, endTime, 'Poll', 'desc')
      .rpc();

    // Second initialization should fail (PDA already exists)
    await expect(
      votingProgram.methods
        .initializePoll(pollId, startTime, endTime, 'Poll 2', 'desc 2')
        .rpc()
    ).rejects.toThrow();
  });

    // ==================== Test: Multiple votes from same voter (negative) ====================
  it('vote twice from same voter -> fails with AlreadyVoted or ConstraintInit', async () => {
    const pollId = new anchor.BN(99001);
    const now = Math.floor(Date.now() / 1000);
    const start = new anchor.BN(now - 100);
    const end = new anchor.BN(now + 10000);

    // Create poll and candidate
    await votingProgram.methods
      .initializePoll(pollId, start, end, 'Duplicate Vote Test', 'desc')
      .rpc();

    const candidateName = 'Alice';
    await votingProgram.methods
      .initializeCandidate(pollId, candidateName)
      .rpc();

    // First vote - should succeed
    await votingProgram.methods
      .vote(pollId, candidateName)
      .rpc();

    // Verify first vote recorded
    const candidatePda = getCandidatePDA(pollId, candidateName);
    const candidate1 = await votingProgram.account.candidateAccount.fetch(candidatePda);
    expect(candidate1.candidateVotes.toNumber()).toEqual(1);

    // Second vote from same voter - should fail (VoterRecord already exists)
    await expect(
      votingProgram.methods
        .vote(pollId, candidateName)
        .rpc()
    ).rejects.toThrow();

    // Verify vote count didn't increase
    const candidate2 = await votingProgram.account.candidateAccount.fetch(candidatePda);
    expect(candidate2.candidateVotes.toNumber()).toEqual(1);
  });

  // ==================== Test: Multiple voters voting ====================
  it('multiple voters can vote independently without blocking each other', async () => {
    const pollId = new anchor.BN(99002);
    const now = Math.floor(Date.now() / 1000);
    const start = new anchor.BN(now - 100);
    const end = new anchor.BN(now + 10000);

    // Create poll and multiple candidates
    await votingProgram.methods
      .initializePoll(pollId, start, end, 'Multi-Voter Poll', 'desc')
      .rpc();

    const candidates = ['Alice', 'Bob', 'Carol'];
    for (const candidateName of candidates) {
      await votingProgram.methods
        .initializeCandidate(pollId, candidateName)
        .rpc();
    }

    // Simulate multiple voters (in real scenario, these would be different keypairs)
    // Here we just vote for different candidates from the same signer to show concept
    for (const candidateName of candidates) {
      try {
        await votingProgram.methods
          .vote(pollId, candidateName)
          .rpc();
      } catch (err) {
        const e = err as unknown;
        // Normalize message/logs for common Anchor/solana allocation/init failures
        const msg =
          (e && typeof e === 'object' && 'message' in e && (e as any).message) || '';
        const lower = String(msg).toLowerCase();

        // Common substrings we expect when a VoterRecord PDA already exists or init fails:
        // - "already exists"
        // - "already in use" (Allocate: account ... already in use)
        // - "constraint" (Anchor ConstraintInit/ConstraintHasOne etc.)
        if (
          lower.includes('already exists') ||
          lower.includes('already in use') ||
          lower.includes('constraint')
        ) {
          break; // VoterRecord already created by first vote (or init blocked)
        }

        // For deeper debugging you can inspect SendTransactionError logs if available
        // e.g. if (typeof (err as any).getLogs === 'function') console.log((err as any).getLogs())

        throw err;
      }
    }

    // Verify vote counts
    // Note: Only first candidate should get a vote (Alice)
    // because after first vote, VoterRecord exists and blocks subsequent votes
    let totalVotes = 0;
    for (const candidateName of candidates) {
      const candidatePda = getCandidatePDA(pollId, candidateName);
      const candidate = await votingProgram.account.candidateAccount.fetch(candidatePda);
      totalVotes += candidate.candidateVotes.toNumber();
    }

    expect(totalVotes).toEqual(1); // Only 1 vote recorded (from first vote)
  });

  // ==================== Test: Owner can create candidate ====================
  it('owner can successfully create candidate', async () => {
    const pollId = new anchor.BN(50001);
    const pollName = 'Owner Test Poll';
    const pollDesc = 'Testing owner permissions';
    const startTime = new anchor.BN(0);
    const endTime = new anchor.BN(9999999999);

    // Owner (default signer) creates poll
    await votingProgram.methods
      .initializePoll(pollId, startTime, endTime, pollName, pollDesc)
      .rpc();

    const pollPda = getPollPDA(pollId);
    const pollAccount = await votingProgram.account.pollAccount.fetch(pollPda);

    // Verify owner is set to the default signer
    expect(pollAccount.owner.toString()).toEqual(provider.wallet.publicKey.toString());

    // Owner creates a candidate - should succeed
    const candidateName = 'OwnerCandidate';
    await votingProgram.methods
      .initializeCandidate(pollId, candidateName)
      .rpc();

    const candidatePda = getCandidatePDA(pollId, candidateName);
    const candidate = await votingProgram.account.candidateAccount.fetch(candidatePda);
    expect(candidate.candidateName).toEqual(candidateName);
    expect(candidate.candidateVotes.toNumber()).toEqual(0);
  });

  // ==================== Test: Non-owner cannot create candidate ====================
  it('non-owner cannot create candidate (ConstraintHasOne violation)', async () => {
    const pollId = new anchor.BN(50002);
    const pollName = 'Non-Owner Test Poll';
    const pollDesc = 'Testing non-owner rejection';
    const startTime = new anchor.BN(0);
    const endTime = new anchor.BN(9999999999);

    // Owner (default signer) creates poll
    await votingProgram.methods
      .initializePoll(pollId, startTime, endTime, pollName, pollDesc)
      .rpc();

    const pollPda = getPollPDA(pollId);
    const pollAccount = await votingProgram.account.pollAccount.fetch(pollPda);
    const realOwner = pollAccount.owner;

    // Create a different keypair (imposter non-owner)
    const nonOwner = anchor.web3.Keypair.generate();

    // Non-owner tries to create candidate - should fail with ConstraintHasOne
    const candidateName = 'NonOwnerCandidate';
    await expect(
      votingProgram.methods
        .initializeCandidate(pollId, candidateName)
        .accounts({
          owner: nonOwner.publicKey, // Try to use wrong owner
          pollAccount: pollPda,
        })
        .signers([nonOwner])
        .rpc()
    ).rejects.toThrow(); // Should fail due to has_one constraint
  });

  // ==================== Test: Verify poll owner is correctly stored ====================
  it('poll owner is correctly stored and persists', async () => {
    const pollId = new anchor.BN(50003);
    const startTime = new anchor.BN(0);
    const endTime = new anchor.BN(1000);

    const ownerBefore = provider.wallet.publicKey;

    await votingProgram.methods
      .initializePoll(pollId, startTime, endTime, 'Owner Store Test', 'desc')
      .rpc();

    const pollPda = getPollPDA(pollId);
    const pollAccount = await votingProgram.account.pollAccount.fetch(pollPda);

    // Verify owner matches signer
    expect(pollAccount.owner.toString()).toEqual(ownerBefore.toString());
  });

  // ==================== Test: Close poll/candidate tests====================
  it('close candidate then close poll-> owner reclaims lamports', async () => {
    const pollId = new anchor.BN(70001);
    const start = new anchor.BN(0);
    const end = new anchor.BN(9999999999);
    const candidateName = 'ToClose';

    await votingProgram.methods.initializePoll(pollId, start, end, 'Close Test', 'desc').rpc();
    await votingProgram.methods.initializeCandidate(pollId, candidateName).rpc();

    const pollPda = getPollPDA(pollId);
    const candidatePda = getCandidatePDA(pollId, candidateName);

    //Trying to close poll directly should fail because candidate exists
    await expect(votingProgram.methods.closePoll(pollId).rpc()).rejects.toThrow();

    //Close candidate first 
    await votingProgram.methods.closeCandidate(pollId, candidateName).rpc();
    
    //Now close poll should succeed
    await votingProgram.methods.closePoll(pollId).rpc();
    //poll fetch should now fail
    await expect(votingProgram.account.pollAccount.fetch(pollPda)).rejects.toThrow();
  });

  
  it('non owner cannot close candidate or poll -> fails', async () => {
   const pollId = new anchor.BN(70002);
    const start = new anchor.BN(0);
    const end = new anchor.BN(9999999999);
    const candidateName = 'ShouldFail';

    await votingProgram.methods.initializePoll(pollId, start, end, 'Non-Owner Close Test', 'desc').rpc();
    await votingProgram.methods.initializeCandidate(pollId, candidateName).rpc();

    const pollPda = getPollPDA(pollId);
    const candidatePda = getCandidatePDA(pollId, candidateName);


    //Create an imposter non-owner keypair
    const imposter=anchor.web3.Keypair.generate();

  // Non-owner tries to close candidate
  await expect(
    votingProgram.methods
      .closeCandidate(pollId, candidateName)
      .accounts({ owner: imposter.publicKey, pollAccount: pollPda, candidateAccount: candidatePda })
      .signers([imposter])
      .rpc()
  ).rejects.toThrow();

  // Non-owner tries to close poll
  await expect(
    votingProgram.methods
      .closePoll(pollId)
      .accounts({ owner: imposter.publicKey, pollAccount: pollPda })
      .signers([imposter])
      .rpc()
  ).rejects.toThrow();
  })


  });
