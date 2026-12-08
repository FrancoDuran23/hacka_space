// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {OrbitClearEscrow} from "../OrbitClearEscrow.sol";

/// @dev Test double. A transfer into the removal fund reenters closeExpired.
/// Not part of the deployment. Hardhat compiles everything under contracts/.
contract ReentrantUSDC is ERC20 {
    OrbitClearEscrow public escrow;
    address public fund;
    uint32 public victim;
    bool public armed;

    constructor() ERC20("Reentrant USD", "rUSDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function arm(OrbitClearEscrow escrow_, address fund_, uint32 victim_) external {
        escrow = escrow_;
        fund = fund_;
        victim = victim_;
        armed = true;
    }

    function disarm() external {
        armed = false;
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (armed && to == fund && address(escrow) != address(0)) {
            armed = false;
            escrow.closeExpired(victim);
        }
    }
}
