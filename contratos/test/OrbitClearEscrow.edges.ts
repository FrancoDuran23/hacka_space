import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();

const YEAR = 365 * 24 * 60 * 60;
const ENVISAT = 27386;
const OTHER = 25544;
const VICTIM = 99999;

const usdc = (n: number) => ethers.parseUnits(String(n), 6);
const hashOf = (s: string) => ethers.keccak256(ethers.toUtf8Bytes(s));

const BAND_YEARS = [5, 10, 25];
const BAND_AMOUNT = [usdc(100_000), usdc(300_000), usdc(800_000)];

const State = { None: 0n, Active: 1n, Refunded: 2n, Forfeited: 3n };

async function deployFixture() {
  const [relayer, fund, operator, stranger] = await ethers.getSigners();

  const token = await ethers.deployContract("MockUSDC");
  const tokenAddress = await token.getAddress();

  const escrow = await ethers.deployContract("OrbitClearEscrow", [
    tokenAddress,
    relayer.address,
    fund.address,
    BAND_YEARS,
    BAND_AMOUNT,
  ]);
  const escrowAddress = await escrow.getAddress();

  await token.mint(operator.address, usdc(3_000_000));
  await token.connect(operator).approve(escrowAddress, ethers.MaxUint256);

  const now = await networkHelpers.time.latest();

  return { escrow, token, relayer, fund, operator, stranger, now };
}

describe("OrbitClearEscrow bordes", function () {
  it("guarda las bandas y MockUSDC usa 6 decimales", async function () {
    const { escrow, token } = await networkHelpers.loadFixture(deployFixture);

    expect(await token.decimals()).to.equal(6);
    expect(await escrow.BAND_COUNT()).to.equal(3n);
    for (let i = 0; i < BAND_YEARS.length; i++) {
      expect(await escrow.bandYears(i)).to.equal(BAND_YEARS[i]);
      expect(await escrow.bandAmount(i)).to.equal(BAND_AMOUNT[i]);
    }
  });

  it("el constructor rechaza cualquiera de las tres direcciones en cero", async function () {
    const { relayer, fund, token } = await networkHelpers.loadFixture(deployFixture);
    const tokenAddress = await token.getAddress();
    const factory = await ethers.getContractFactory("OrbitClearEscrow");
    const years: [number, number, number] = [5, 10, 25];
    const amounts: [bigint, bigint, bigint] = [BAND_AMOUNT[0], BAND_AMOUNT[1], BAND_AMOUNT[2]];
    const zero = ethers.ZeroAddress;

    await expect(
      factory.deploy(zero, relayer.address, fund.address, years, amounts),
    ).to.be.revertedWithCustomError(factory, "ZeroAddress");
    await expect(
      factory.deploy(tokenAddress, zero, fund.address, years, amounts),
    ).to.be.revertedWithCustomError(factory, "ZeroAddress");
    await expect(
      factory.deploy(tokenAddress, relayer.address, zero, years, amounts),
    ).to.be.revertedWithCustomError(factory, "ZeroAddress");
  });

  it("rechaza operador cero, lanzamiento cero y un reingreso sin fecha", async function () {
    const { escrow, relayer, operator, now } = await networkHelpers.loadFixture(deployFixture);

    await expect(
      escrow.connect(relayer).register(ENVISAT, ethers.ZeroAddress, now, now, 0, hashOf("x")),
    ).to.be.revertedWithCustomError(escrow, "ZeroAddress");

    await expect(
      escrow.connect(relayer).register(ENVISAT, operator.address, 0, 0, 0, hashOf("x")),
    ).to.be.revertedWithCustomError(escrow, "InvalidLaunchDate");

    await escrow.connect(relayer).register(ENVISAT, operator.address, now, now, 0, hashOf("x"));
    await expect(
      escrow.connect(relayer).attestReentry(ENVISAT, 0, hashOf("x")),
    ).to.be.revertedWithCustomError(escrow, "InvalidDecayDate");
    expect((await escrow.escrowOf(ENVISAT)).state).to.equal(State.Active);
  });

  it("un NORAD desconocido o ya liquidado no se puede cerrar ni reacreditar", async function () {
    const { escrow, relayer, operator, now } = await networkHelpers.loadFixture(deployFixture);

    await expect(escrow.attestReentry(ENVISAT, now, hashOf("x")))
      .to.be.revertedWithCustomError(escrow, "UnknownEscrow")
      .withArgs(ENVISAT);
    await expect(escrow.closeExpired(ENVISAT))
      .to.be.revertedWithCustomError(escrow, "UnknownEscrow")
      .withArgs(ENVISAT);

    await escrow.connect(relayer).register(ENVISAT, operator.address, now, now, 0, hashOf("x"));
    await escrow.connect(relayer).attestReentry(ENVISAT, now, hashOf("ok"));

    await expect(escrow.closeExpired(ENVISAT))
      .to.be.revertedWithCustomError(escrow, "EscrowNotActive")
      .withArgs(ENVISAT);
    expect(await escrow.isExpired(ENVISAT)).to.equal(false);
    expect(await escrow.isExpired(OTHER)).to.equal(false);
  });

  it("en el deadline exacto devuelve; un segundo despues decomisa", async function () {
    const { escrow, token, relayer, fund, operator, now } =
      await networkHelpers.loadFixture(deployFixture);

    await escrow.connect(relayer).register(ENVISAT, operator.address, now, now, 0, hashOf("a"));
    const deadline = (await escrow.escrowOf(ENVISAT)).deadline;

    const operatorBefore = await token.balanceOf(operator.address);
    await expect(
      escrow.connect(relayer).attestReentry(ENVISAT, deadline, hashOf("on-time")),
    ).to.emit(escrow, "Refunded");
    expect((await token.balanceOf(operator.address)) - operatorBefore).to.equal(BAND_AMOUNT[0]);

    const launchedAt = now - 10;
    await escrow
      .connect(relayer)
      .register(OTHER, operator.address, launchedAt, launchedAt, 0, hashOf("b"));
    const lateDeadline = (await escrow.escrowOf(OTHER)).deadline;
    const fundBefore = await token.balanceOf(fund.address);
    await expect(escrow.connect(relayer).attestReentry(OTHER, lateDeadline + 1n, hashOf("late")))
      .to.emit(escrow, "Forfeited")
      .withArgs(OTHER, fund.address, BAND_AMOUNT[0], 0n);
    expect((await token.balanceOf(fund.address)) - fundBefore).to.equal(BAND_AMOUNT[0]);
  });

  it("closeExpired no corre en el segundo del deadline y si en el siguiente", async function () {
    const { escrow, relayer, fund, operator, now } =
      await networkHelpers.loadFixture(deployFixture);

    await escrow.connect(relayer).register(ENVISAT, operator.address, now, now, 0, hashOf("x"));
    const deadline = Number((await escrow.escrowOf(ENVISAT)).deadline);

    // The closing transaction itself is mined at `deadline`. A later block would already be past it.
    await networkHelpers.time.setNextBlockTimestamp(deadline);
    await expect(escrow.closeExpired(ENVISAT))
      .to.be.revertedWithCustomError(escrow, "NotExpired")
      .withArgs(ENVISAT);
    expect(await escrow.isExpired(ENVISAT)).to.equal(false);

    await networkHelpers.time.setNextBlockTimestamp(deadline + 1);
    await expect(escrow.closeExpired(ENVISAT))
      .to.emit(escrow, "Forfeited")
      .withArgs(ENVISAT, fund.address, BAND_AMOUNT[0], 1n);
  });

  it("sin allowance el registro revierte y no deja escrow ni contador", async function () {
    const { escrow, token, relayer, operator, now } =
      await networkHelpers.loadFixture(deployFixture);

    await token.connect(operator).approve(await escrow.getAddress(), 0);
    await expect(
      escrow.connect(relayer).register(ENVISAT, operator.address, now, now, 0, hashOf("x")),
    ).to.be.revertedWithCustomError(token, "ERC20InsufficientAllowance");

    expect((await escrow.escrowOf(ENVISAT)).state).to.equal(State.None);
    expect(await escrow.totalDeposited()).to.equal(0n);
    expect(await token.balanceOf(await escrow.getAddress())).to.equal(0n);
  });

  it("varios NORAD no mezclan depositos, devoluciones ni decomisos", async function () {
    const { escrow, token, relayer, fund, operator, now } =
      await networkHelpers.loadFixture(deployFixture);
    // Band 1 allows 10 years, so 11 years after launch the reentry is already late.
    const old = now - 11 * YEAR;

    await escrow.connect(relayer).register(ENVISAT, operator.address, now, now, 0, hashOf("a"));
    await escrow.connect(relayer).register(OTHER, operator.address, old, old, 1, hashOf("b"));
    await escrow
      .connect(relayer)
      .register(VICTIM, operator.address, now, now + YEAR, 2, hashOf("c"));

    await escrow.connect(relayer).attestReentry(ENVISAT, now, hashOf("ok"));
    await escrow.connect(relayer).attestReentry(OTHER, now, hashOf("late"));

    expect(await escrow.totalDeposited()).to.equal(
      BAND_AMOUNT[0] + BAND_AMOUNT[1] + BAND_AMOUNT[2],
    );
    expect(await escrow.totalRefunded()).to.equal(BAND_AMOUNT[0]);
    expect(await escrow.totalForfeited()).to.equal(BAND_AMOUNT[1]);
    expect(await token.balanceOf(await escrow.getAddress())).to.equal(BAND_AMOUNT[2]);
    expect(await token.balanceOf(fund.address)).to.equal(BAND_AMOUNT[1]);
    expect((await escrow.escrowOf(VICTIM)).state).to.equal(State.Active);
    expect(await escrow.isExpired(VICTIM)).to.equal(false);
  });

  it("el guard de reentrada impide que el token cierre otro escrow en el mismo transfer", async function () {
    const [relayer, fund, operator] = await ethers.getSigners();
    const token = await ethers.deployContract("ReentrantUSDC");
    const escrow = await ethers.deployContract("OrbitClearEscrow", [
      await token.getAddress(),
      relayer.address,
      fund.address,
      BAND_YEARS,
      BAND_AMOUNT,
    ]);
    await token.mint(operator.address, usdc(3_000_000));
    await token.connect(operator).approve(await escrow.getAddress(), ethers.MaxUint256);

    const now = await networkHelpers.time.latest();
    const old = now - 6 * YEAR;
    await escrow.connect(relayer).register(VICTIM, operator.address, old, old, 0, hashOf("victim"));
    await escrow.connect(relayer).register(OTHER, operator.address, old, old, 0, hashOf("other"));
    expect(await escrow.isExpired(VICTIM)).to.equal(true);

    await token.arm(await escrow.getAddress(), fund.address, VICTIM);
    await expect(
      escrow.connect(relayer).attestReentry(OTHER, now, hashOf("late")),
    ).to.be.revertedWithCustomError(escrow, "ReentrancyGuardReentrantCall");

    expect((await escrow.escrowOf(OTHER)).state).to.equal(State.Active);
    expect((await escrow.escrowOf(VICTIM)).state).to.equal(State.Active);
    expect(await token.armed()).to.equal(true);

    await token.disarm();
    await expect(escrow.connect(relayer).attestReentry(OTHER, now, hashOf("late"))).to.emit(
      escrow,
      "Forfeited",
    );
    await expect(escrow.closeExpired(VICTIM)).to.emit(escrow, "Forfeited");
  });
});
