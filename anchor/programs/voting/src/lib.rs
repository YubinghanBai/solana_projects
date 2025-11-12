use anchor_lang::prelude::*;

declare_id!("DfrsZDRxPb7QNRa5mAaJd5LQf68y1atgtwKPo1Aow2Qu");

#[program]
pub mod voting {
    use super::*;

    //Context<T> to carry all accounts needed for this instruction ,automatically deserialized and validated by Anchor
    pub fn initialize_poll(ctx: Context<InitializePoll>, 
                                _poll_id: u64, 
                                start_time: u64, 
                                end_time: u64,
                                name: String,
                                description: String) -> Result<()> {

            let poll=&mut ctx.accounts.poll_account; 

            //authorization check : signer is owner
            poll.owner=ctx.accounts.signer.key();       
            // Validate inputs
            require!(end_time > start_time, ErrorCode::InvalidTimeRange);
            require!(name.as_bytes().len() <= 32, ErrorCode::PollNameTooLong);
            require!(description.as_bytes().len() <= 280, ErrorCode::DescriptionTooLong);
            
            // Initialize poll account data
            ctx.accounts.poll_account.poll_name = name;
            ctx.accounts.poll_account.poll_description = description;
            ctx.accounts.poll_account.poll_voting_start = start_time;
            ctx.accounts.poll_account.poll_voting_end = end_time;
            ctx.accounts.poll_account.poll_option_index = 0;
            
            msg!("Poll initialized: id={}, name={}", _poll_id, ctx.accounts.poll_account.poll_name);
            Ok(())
        }

        pub fn initialize_candidate(ctx: Context<InitializeCandidate>, 
                                    _poll_id: u64, 
                                    candidate: String) -> Result<()> {
            // Validate candidate name length
            require!(candidate.as_bytes().len() <= 32, ErrorCode::CandidateNameTooLong);
            
            // Initialize candidate account data
            ctx.accounts.candidate_account.candidate_name = candidate;
            ctx.accounts.candidate_account.candidate_votes = 0;
            // Increment poll's candidate count
            ctx.accounts.poll_account.poll_option_index += 1;
            
            msg!("Candidate initialized: {}", ctx.accounts.candidate_account.candidate_name);
            Ok(())
        }

        pub fn vote(ctx: Context<Vote>, _poll_id: u64, _candidate: String) -> Result<()> {
            let candidate_account = &mut ctx.accounts.candidate_account;
            let voter_record = &mut ctx.accounts.voter_record;
            let current_time = Clock::get()?.unix_timestamp;

            //Validate voting period
            if current_time > (ctx.accounts.poll_account.poll_voting_end as i64) {
                return Err(ErrorCode::VotingEnded.into());
            }

            if current_time <= (ctx.accounts.poll_account.poll_voting_start as i64) {
                return Err(ErrorCode::VotingNotStarted.into());
            }

            //Record voter's choice (used for auditing)
            voter_record.voter=ctx.accounts.signer.key();
            voter_record.poll_id=_poll_id;
            voter_record.voted_for=_candidate.clone();
            voter_record.timestamp=current_time;

            //Increment candidate's vote count
            candidate_account.candidate_votes += 1;

            msg!("Vote recorded: voter={}, poll_id={}, voted_for={}", 
         ctx.accounts.signer.key(), _poll_id, _candidate);

            Ok(())
        }

        pub fn close_poll(ctx:Context<ClosePoll>,_poll_id: u64) -> Result<()> {
            // Optional: we could require poll_option_index == 0 (no candidates) or enforce other checks.
            // But Anchor will automatically transfer lamports from poll_account to owner because of `close = owner`.
            let poll=&ctx.accounts.poll_account;
            require!(poll.poll_option_index == 0, ErrorCode::PollHasCandidates);
            msg!("Closing poll: id={}", _poll_id);
            Ok(())
        }

        pub fn close_candidate(ctx:Context<CloseCandidate>,_poll_id: u64, candidate:String) -> Result<()> {
            // Decrement poll's candidate count
            let poll=&mut ctx.accounts.poll_account;
            if poll.poll_option_index>0{
                poll.poll_option_index -= 1;
            }
           
            msg!("Candidate closed: {} (poll_id={})", candidate, _poll_id);
            Ok(())
        }
}


//Marco to automatically generate accouns check （is_signer、is_writable、PDA seeds/bump)
//Store all accounts into ctx.accounts 
#[derive(Accounts)]
//this instruction accept an extra parameter poll_id to calculate PDA (seeds)
#[instruction(poll_id:u64)]
pub struct InitializePoll<'info> {
    #[account(mut)]
    pub signer: Signer<'info>, //owner + payer

    #[account(
        init, //create new account
        payer=signer, //owner=signer
        space=8+PollAccount::INIT_SPACE, 
        seeds=[b"poll".as_ref(), poll_id.to_le_bytes().as_ref()], //determine PDA
        bump
    )]
    pub poll_account: Account<'info, PollAccount>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(_poll_id:u64, candidate:String)]
pub struct InitializeCandidate<'info> {
    // The account must match poll_account.owner
    // The payer (owner) will be debited when creating the candidate_account, so it must be mutable
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        mut,
        has_one = owner, //Anchor check: poll_account.owner == owner.pubkey
        seeds = [b"poll".as_ref(), _poll_id.to_le_bytes().as_ref()],
        bump
    )]
    pub poll_account: Account<'info, PollAccount>,

    #[account(
        init,
        payer = owner,
        space = 8 + CandidateAccount::INIT_SPACE,
        seeds = [b"candidate".as_ref(), _poll_id.to_le_bytes().as_ref(), candidate.as_ref()],
        bump
    )]
    pub candidate_account: Account<'info, CandidateAccount>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(poll_id:u64, candidate:String)]
pub struct Vote<'info>{
    #[account(mut)]
    pub signer: Signer<'info>,

    #[account(
        mut,
        seeds=[b"poll".as_ref(),poll_id.to_le_bytes().as_ref()],
        bump
    )]
    pub poll_account: Account<'info, PollAccount>,

    #[account(
        mut,
        seeds=[b"candidate".as_ref(), poll_id.to_le_bytes().as_ref(), candidate.as_ref()],
        bump
    )]
    pub candidate_account: Account<'info, CandidateAccount>,

    //VoterRecord PDA to prevent double voting
    #[account(
        init,
        payer=signer,
        space=8+VoterRecord::INIT_SPACE,
        // Unique PDA per voter per poll
        seeds=[b"voter".as_ref(),poll_id.to_le_bytes().as_ref(), signer.key().as_ref()],
        bump
    )]
    pub voter_record: Account<'info, VoterRecord>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(_poll_id:u64)]
pub struct ClosePoll<'info>{
    #[account(
        mut,
        has_one = owner, //ensures poll_account.owner == owner.key()
        seeds=[b"poll".as_ref(), _poll_id.to_le_bytes().as_ref()],
        bump,
        close=owner //when this account is dropped, its lamports are sent to owner
    )]
    pub poll_account: Account<'info, PollAccount>,

    pub owner: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(_poll_id:u64, candidate:String)]
pub struct CloseCandidate<'info>{
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        mut,
        has_one = owner, //Anchor check: poll_account.owner == owner.pubkey
        seeds = [b"poll".as_ref(), _poll_id.to_le_bytes().as_ref()],
        bump
    )]
    pub poll_account: Account<'info, PollAccount>,

    #[account(
        mut,
        seeds = [b"candidate".as_ref(), _poll_id.to_le_bytes().as_ref(), candidate.as_ref()],
        bump,
        close=owner //when this account is dropped, its lamports are sent to owner
    )]
    pub candidate_account: Account<'info, CandidateAccount>,

    pub system_program: Program<'info, System>,


}

//Poll Account Store Metadata and options counter
//Marco account automatically generate Borsh serialization/deserialization and space calculation traits
#[account]
#[derive(InitSpace)]
pub struct PollAccount{
    pub owner: Pubkey, //store owner pubkey, as unqiue identifier for authorization checks
    #[max_len(32)]
    pub poll_name: String,
    #[max_len(280)]
    pub poll_description: String,
    pub poll_voting_start: u64,
    pub poll_voting_end: u64,
    pub poll_option_index: u64,
}


//Candidate Account Store candidate name and votes count
#[account]
#[derive(InitSpace)]
pub struct CandidateAccount{
    #[max_len(32)]
    pub candidate_name: String,
    pub candidate_votes: u64,
}

#[account]
#[derive(InitSpace)]
pub struct VoterRecord{
    pub voter: Pubkey,
    pub poll_id: u64,
    #[max_len(32)]
    pub voted_for: String,
    pub timestamp: i64,
}

#[error_code]
pub enum ErrorCode{
    #[msg("Voting has not started yet")]
    VotingNotStarted,

    #[msg("Voting has ended")]
    VotingEnded,
    
    #[msg("Poll end time must be after start time")]
    InvalidTimeRange,
    
    #[msg("Poll name is too long (max 32 bytes)")]
    PollNameTooLong,
    
    #[msg("Poll description is too long (max 280 bytes)")]
    DescriptionTooLong,
    
    #[msg("Candidate name is too long (max 32 bytes)")]
    CandidateNameTooLong,

     #[msg("Voter has already voted in this poll")]
    AlreadyVoted,

    #[msg("Unauthorized")]
    Unauthorized,

   #[msg("Poll still has candidates; close them first")]
    PollHasCandidates,

}