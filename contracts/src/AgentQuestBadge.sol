// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";

/// @title AgentQuestBadge
/// @notice Testnet badge for the `mint-badge` quest (design §6.2). No owner, no upgrades, no payable paths.
/// @dev `mint()` takes no arguments so the server-side template cannot be steered by agent input
///      (NFR-SEC-01). One badge per address keeps duplicate submissions harmless (FR-QST-04).
contract AgentQuestBadge is ERC721 {
    error AlreadyMinted(address account);

    event BadgeMinted(address indexed to, uint256 tokenId);

    uint256 public totalMinted;

    constructor() ERC721("Agent Quest Badge", "AQB") {}

    function mint() external returns (uint256 tokenId) {
        if (balanceOf(msg.sender) != 0) revert AlreadyMinted(msg.sender);
        tokenId = ++totalMinted;
        _mint(msg.sender, tokenId);
        emit BadgeMinted(msg.sender, tokenId);
    }
}
