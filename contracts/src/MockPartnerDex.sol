// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title MockPartnerDex
/// @notice Stand-in for a partner DEX in the `mock-swap` quest (design §6.2, FR-PTN-01).
///         Nothing of value moves: balances are internal bookkeeping for display only, and the
///         contract has no payable functions, so every call carries value 0 (FR-WAL-03).
contract MockPartnerDex {
    error AmountOutOfRange(uint256 amountIn);

    event Swap(address indexed user, uint256 amountIn, uint256 amountOut);

    /// @notice Largest accepted `amountIn` (100 mock tokens with 18 decimals).
    uint256 public constant MAX_AMOUNT_IN = 100e18;
    /// @notice Fixed mock rate: 0.3% fee, like a constant-product pool at parity.
    uint256 public constant FEE_BPS = 30;

    mapping(address => uint256) public swappedIn;
    mapping(address => uint256) public receivedOut;
    mapping(address => uint256) public swapCount;

    function demoSwap(uint256 amountIn) external returns (uint256 amountOut) {
        if (amountIn == 0 || amountIn > MAX_AMOUNT_IN) revert AmountOutOfRange(amountIn);
        amountOut = quote(amountIn);
        swappedIn[msg.sender] += amountIn;
        receivedOut[msg.sender] += amountOut;
        swapCount[msg.sender] += 1;
        emit Swap(msg.sender, amountIn, amountOut);
    }

    function quote(uint256 amountIn) public pure returns (uint256) {
        return (amountIn * (10_000 - FEE_BPS)) / 10_000;
    }
}
