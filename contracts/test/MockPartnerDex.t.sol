// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {MockPartnerDex} from "../src/MockPartnerDex.sol";

contract MockPartnerDexTest is Test {
    MockPartnerDex internal dex;

    address internal alice = makeAddr("alice");

    event Swap(address indexed user, uint256 amountIn, uint256 amountOut);

    function setUp() public {
        dex = new MockPartnerDex();
    }

    function test_demoSwap_emitsAndRecords() public {
        vm.expectEmit(true, false, false, true, address(dex));
        emit Swap(alice, 1e18, 0.997e18);
        vm.prank(alice);
        uint256 out = dex.demoSwap(1e18);

        assertEq(out, 0.997e18);
        assertEq(dex.swappedIn(alice), 1e18);
        assertEq(dex.receivedOut(alice), 0.997e18);
        assertEq(dex.swapCount(alice), 1);
    }

    function test_demoSwap_acceptsMax() public {
        vm.prank(alice);
        dex.demoSwap(100e18);
        assertEq(dex.swappedIn(alice), 100e18);
    }

    function test_demoSwap_rejectsZeroAndAboveMax() public {
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(MockPartnerDex.AmountOutOfRange.selector, 0));
        dex.demoSwap(0);
        vm.expectRevert(abi.encodeWithSelector(MockPartnerDex.AmountOutOfRange.selector, 100e18 + 1));
        dex.demoSwap(100e18 + 1);
        vm.stopPrank();
    }

    function testFuzz_demoSwap_outputNeverExceedsInput(uint256 amountIn) public {
        amountIn = bound(amountIn, 1, dex.MAX_AMOUNT_IN());
        vm.prank(alice);
        uint256 out = dex.demoSwap(amountIn);
        assertLe(out, amountIn);
        assertEq(out, dex.quote(amountIn));
    }

    function test_rejectsValue() public {
        vm.deal(alice, 1 ether);
        vm.prank(alice);
        (bool ok,) = address(dex).call{value: 1 wei}(abi.encodeCall(MockPartnerDex.demoSwap, (1e18)));
        assertFalse(ok, "demoSwap must not accept value");
        assertEq(address(dex).balance, 0);
    }
}
