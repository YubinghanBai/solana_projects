import { useSolana } from '@/components/solana/use-solana'
import { WalletDropdown } from '@/components/wallet-dropdown'
import { AppHero } from '@/components/app-hero'
import { VotingUiProgramExplorerLink } from './ui/voting-ui-program-explorer-link'
import { VotingUiCreate } from './ui/voting-ui-create'
import { VotingUiProgram } from '@/features/voting/ui/voting-ui-program'

export default function VotingFeature() {
  const { account } = useSolana()

  if (!account) {
    return (
      <div className="max-w-4xl mx-auto">
        <div className="hero py-[64px]">
          <div className="hero-content text-center">
            <WalletDropdown />
          </div>
        </div>
      </div>
    )
  }

  return (
    <div>
      <AppHero title="Voting" subtitle={'Run the program by clicking the "Run program" button.'}>
        <p className="mb-6">
          <VotingUiProgramExplorerLink />
        </p>
        <VotingUiCreate account={account} />
      </AppHero>
      <VotingUiProgram />
    </div>
  )
}
