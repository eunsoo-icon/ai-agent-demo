// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {AgentQuestBadge} from "../src/AgentQuestBadge.sol";

contract AgentQuestBadgeTest is Test {
    AgentQuestBadge internal badge;

    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");

    event BadgeMinted(address indexed to, uint256 tokenId);

    function setUp() public {
        badge = new AgentQuestBadge();
    }

    function test_mint_issuesBadgeToCaller() public {
        vm.expectEmit(true, false, false, true, address(badge));
        emit BadgeMinted(alice, 1);
        vm.prank(alice);
        uint256 id = badge.mint();

        assertEq(id, 1);
        assertEq(badge.ownerOf(1), alice);
        assertEq(badge.balanceOf(alice), 1);
        assertEq(badge.totalMinted(), 1);
    }

    function test_mint_onePerAddress() public {
        vm.startPrank(alice);
        badge.mint();
        vm.expectRevert(abi.encodeWithSelector(AgentQuestBadge.AlreadyMinted.selector, alice));
        badge.mint();
        vm.stopPrank();
        assertEq(badge.totalMinted(), 1);
    }

    function test_mint_blockedAfterTransferInToo() public {
        vm.prank(alice);
        badge.mint();
        vm.prank(bob);
        badge.mint();
        vm.prank(bob);
        badge.transferFrom(bob, alice, 2);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(AgentQuestBadge.AlreadyMinted.selector, alice));
        badge.mint();
    }

    function test_mint_differentAddressesGetSequentialIds() public {
        vm.prank(alice);
        assertEq(badge.mint(), 1);
        vm.prank(bob);
        assertEq(badge.mint(), 2);
    }

    function test_rejectsValue() public {
        vm.deal(alice, 1 ether);
        vm.prank(alice);
        (bool ok,) = address(badge).call{value: 1 wei}(abi.encodeCall(AgentQuestBadge.mint, ()));
        assertFalse(ok, "mint must not accept value");
        assertEq(address(badge).balance, 0);
    }

    function test_metadata() public view {
        assertEq(badge.name(), "Agent Quest Badge");
        assertEq(badge.symbol(), "AQB");
    }
}
