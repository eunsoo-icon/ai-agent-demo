// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";

import {AgentQuestBadge} from "../src/AgentQuestBadge.sol";
import {MockPartnerDex} from "../src/MockPartnerDex.sol";

/// @notice Deploys both quest contracts. The operator runs it locally; the key never reaches Vercel.
/// @dev Dry run:   forge script script/Deploy.s.sol
///      Testnet:   forge script script/Deploy.s.sol --rpc-url base_sepolia --broadcast \
///                   --private-key $DEPLOYER_PRIVATE_KEY
///      Put the printed addresses in BADGE_CONTRACT_ADDRESS and MOCK_DEX_CONTRACT_ADDRESS.
contract Deploy is Script {
    uint256 internal constant BASE_SEPOLIA = 84532;
    uint256 internal constant ANVIL = 31337;

    function run() external returns (AgentQuestBadge badge, MockPartnerDex dex) {
        require(block.chainid == BASE_SEPOLIA || block.chainid == ANVIL, "testnet or anvil only (C-06)");

        vm.startBroadcast();
        badge = new AgentQuestBadge();
        dex = new MockPartnerDex();
        vm.stopBroadcast();

        console2.log("chain id", block.chainid);
        console2.log("BADGE_CONTRACT_ADDRESS", address(badge));
        console2.log("MOCK_DEX_CONTRACT_ADDRESS", address(dex));
    }
}
