import {
  AccountUpdate,
  Bool,
  DeployArgs,
  method,
  Permissions,
  Provable,
  PublicKey,
  TokenContract,
  State,
  state,
  UInt64,
  VerificationKey,
  Field,
  Struct,
  AccountUpdateForest,
  Int64,
  UInt32,
  fetchAccount,
  Mina,
} from "o1js";
import { setRemainingStateToZero } from "@silvana-one/storage";
import {
  FungibleTokenAdminBase,
  FungibleTokenContract,
} from "./FungibleTokenContract.js";

/**
 * Default bonding curve:
 * Initial price: 1 MINA per 100,000 tokens (0.00001 MINA per token), or 10_000 / 10 ** 9
 * Curve K: 1 MINA per 100,000 tokens (0.00001 MINA per token), or 10_000 / 10 ** 9 MINA
 * Owner fee: 10% in 0.001 % units(10 * 1000 = 10_000)
 * Price formula: price = startPrice + curveK * totalSupply
 * Example:
 * If supply is 200,000 tokens, price = 1 MINA + 1 MINA * 200_000 / 100_000 = 3 MINA per 100,000 tokens
 * or per token in MINA/1e9
 * 10000 + 10000 * 200_000 / 100_000 = 30000 per token,
 * or 30_000 * 100_000 = 3_000_000_000, or 3 MINA per 100,000 tokens
 *
 * To calculate the max supply for the given price for 100,000 tokens:
 * price = startPrice + curveK * totalSupply
 * price - startPrice = curveK * totalSupply
 * (price - startPrice) / curveK = totalSupply
 * (3 MINA - 1 MINA) / 1 MINA = 2 * 100_000 = 200_000 tokens
 * (30_000 - 10_000) / 10_000 = 2 * 100_000 = 200_000 tokens
 * or, in 1e9 units:
 * (30_000 - 10_000) * 1e9 * 100_000 / 10_000 = 200_000_000_000_000, or to avoid overflow,
 * (30_000 - 10_000) * 1e9 / 10_000 * 100_000  = 200_000_000_000_000
 */

export class BondingCurveParams extends Struct({
  startPrice: UInt64,
  curveK: UInt64,
  fee: UInt32, // 1000 = 1%
  mintingIsAllowed: Bool,
}) {
  pack() {
    return Field.fromBits([
      ...this.startPrice.value.toBits(64),
      ...this.curveK.value.toBits(64),
      ...this.fee.value.toBits(32),
      this.mintingIsAllowed,
    ]);
  }
  static unpack(field: Field): BondingCurveParams {
    const bits = field.toBits(64 + 64 + 32 + 1);
    const startPrice = UInt64.Unsafe.fromField(
      Field.fromBits(bits.slice(0, 64))
    );
    const curveK = UInt64.Unsafe.fromField(
      Field.fromBits(bits.slice(64, 64 + 64))
    );
    const fee = UInt32.Unsafe.fromField(
      Field.fromBits(bits.slice(64 + 64, 64 + 64 + 32))
    );
    const mintingIsAllowed = bits[64 + 64 + 32];
    return new BondingCurveParams({
      startPrice,
      curveK,
      fee,
      mintingIsAllowed,
    });
  }
}

/** The event contains the fee also if it stayed in the reserve, see `payFee()`. */
export class BondingMintEvent extends Struct({
  to: PublicKey,
  amount: UInt64,
  price: UInt64,
  payment: UInt64,
  fee: UInt64,
}) {}

/** The event contains the fee also if it stayed in the reserve, see `payFee()`. */
export class BondingRedeemEvent extends Struct({
  seller: PublicKey,
  amount: UInt64,
  payment: UInt64,
  minBalance: UInt64,
  maxSupply: UInt64,
  fee: UInt64,
}) {}

export class BondingCurveAdminInitializeProps extends Struct({
  tokenAddress: PublicKey,
  startPrice: UInt64,
  curveK: UInt64,
  feeMaster: PublicKey,
  fee: UInt32, // 1000 = 1%
  launchFee: UInt64,
  numberOfNewAccounts: UInt64,
}) {}

export class FungibleTokenBondingCurveAdmin
  extends TokenContract
  implements FungibleTokenAdminBase
{
  @state(PublicKey) owner = State<PublicKey>(PublicKey.empty());
  @state(PublicKey) token = State<PublicKey>(PublicKey.empty());
  @state(PublicKey) feeMaster = State<PublicKey>(PublicKey.empty());
  @state(Field) curve = State<Field>();
  @state(Bool) insideMint = State<Bool>(Bool(false));

  events = {
    mint: BondingMintEvent,
    redeem: BondingRedeemEvent,
  };

  /**
   * Deploys the contract.
   * It does not set the state: `initialize()` sets all of it and must be called in the same transaction.
   */
  async deploy(props: DeployArgs) {
    await super.deploy(props);
    this.account.permissions.set({
      ...Permissions.default(),
      // Without it, anyone could change the tracked supply, which sets the price in redeem()
      access: Permissions.proof(),
      setVerificationKey:
        Permissions.VerificationKey.impossibleDuringCurrentVersion(),
      setPermissions: Permissions.impossible(),
      send: Permissions.proof(),
    });
  }

  async approveBase(forest: AccountUpdateForest) {
    throw Error("Transfer not allowed");
  }

  /**
   * Sets the state and creates the account that tracks the supply. The sender becomes the owner.
   * Can be called only once, in the same transaction as `deploy()`.
   */
  @method
  async initialize(props: BondingCurveAdminInitializeProps) {
    const {
      tokenAddress,
      feeMaster,
      startPrice,
      curveK,
      fee,
      launchFee,
      numberOfNewAccounts,
    } = props;
    // With other values mint() could take MINA that redeem() never pays back
    startPrice.assertGreaterThan(UInt64.zero, "The start price is zero");
    curveK.assertGreaterThan(UInt64.zero, "The slope of the curve is zero");
    fee.assertLessThanOrEqual(UInt32.from(10_000), "The fee is above 10%");
    // This method sets all the state fields, which makes provedState true
    this.account.provedState.requireEquals(Bool(false));
    this.token.set(tokenAddress);
    this.feeMaster.set(feeMaster);
    this.curve.set(
      new BondingCurveParams({
        startPrice,
        curveK,
        fee,
        mintingIsAllowed: Bool(false),
      }).pack()
    );

    /*
      We cannot constrain the circulating supply of the token,
      as the error Can't transfer to/from the circulation account
      is thrown for ANY AccountUpdate for the circulation tracking account
      so we keep the copy if the circulation amount  here and sync sometimes
      in the case the user burns tokens without calling the redeem method
    */
    const supplyUpdate = AccountUpdate.createSigned(
      this.address,
      this.deriveTokenId()
    );
    let permissions = Permissions.default();
    permissions.send = Permissions.none();
    permissions.setPermissions = Permissions.impossible();
    supplyUpdate.account.permissions.set(permissions);

    const payment = launchFee.add(
      numberOfNewAccounts.mul(UInt64.from(1_000_000_000))
    );
    const owner = this.sender.getUnconstrained();
    const ownerUpdate = AccountUpdate.create(owner);
    ownerUpdate.requireSignature();
    this.owner.set(owner);
    this.insideMint.set(Bool(false));
    setRemainingStateToZero(this.self);
    ownerUpdate.body.useFullCommitment = Bool(true);
    ownerUpdate.account.balance.requireBetween(payment, UInt64.MAXINT());
    ownerUpdate.balance.subInPlace(payment);
    const feeUpdate = AccountUpdate.create(feeMaster);
    feeUpdate.balance.addInPlace(launchFee);
  }

  /**
   * Sells tokens.
   *
   * @param price - The price of 10^9 units, in nanomina. It must be at least the price of the curve and the reserve per token.
   * @param minSupply - Get it from `mintLimit()` before the transaction. The mint fails if the supply is lower,
   * or if the reserve is higher than `price * minSupply`. Zero means that there are no tokens.
   * It is an argument, so that the proof can be made later, when the curve has already changed.
   */
  @method async mint(
    to: PublicKey,
    amount: UInt64,
    price: UInt64,
    minSupply: UInt64
  ) {
    this.insideMint.getAndRequireEquals().assertEquals(Bool(false));
    this.insideMint.set(Bool(true));
    const tokenAddress = this.token.getAndRequireEquals();
    const token = new BondingCurveFungibleToken(tokenAddress);
    const { startPrice, curveK, fee, mintingIsAllowed } =
      BondingCurveParams.unpack(this.curve.getAndRequireEquals());
    const buyer = this.sender.getUnconstrained();
    const buyerUpdate = AccountUpdate.create(buyer);
    buyerUpdate.requireSignature();
    buyerUpdate.body.useFullCommitment = Bool(true);
    const owner = this.owner.getAndRequireEquals();
    const isOwner = owner.equals(buyer);
    const canMint = isOwner.or(mintingIsAllowed);
    canMint.assertTrue("Minting is disabled for this token");
    this.curve.set(
      new BondingCurveParams({
        startPrice,
        curveK,
        fee,
        mintingIsAllowed: Bool(true),
      }).pack()
    );

    /*
     * (price - startPrice) / curveK = totalSupply
     * (3 MINA - 1 MINA) / 1 MINA = 2 * 100_000 = 200_000 tokens
     * (30_000 - 10_000) / 10_000 = 2 * 100_000 = 200_000 tokens
     * or, in 1e9 units:
     * (30_000 - 10_000) * 1e9 * 100_000 / 10_000 = 200_000_000_000_000, or to avoid overflow,
     * (30_000 - 10_000) * 1e9 / 10_000 * 100_000  = 200_000_000_000_000
     * (price - startPrice) * 1e9 / curveK * 100_000 = maximumSupply
     * maximumSupply * curveK = (price - startPrice) * 1e14
     * maximumSupply * curveK + startPrice * 1e14 = price * 1e14
     *
     */

    const maximumSupplyField = Provable.witness(Field, () => {
      if (price.toBigInt() < startPrice.toBigInt()) {
        throw Error("Price must be greater than or equal to the start price");
      }
      const limit =
        ((price.toBigInt() - startPrice.toBigInt()) * 10n ** 14n) /
        curveK.toBigInt();
      const max = UInt64.MAXINT().toBigInt() - 1n;
      return Field.from(limit < max ? limit : max);
    });

    maximumSupplyField
      .mul(curveK.value)
      .add(startPrice.value.mul(Field.from(10 ** 14)))
      .assertLessThanOrEqual(price.value.mul(Field.from(10 ** 14)));

    maximumSupplyField.assertLessThan(UInt64.MAXINT().value);
    // Without tokens there are no holders, then the reserve does not limit the price
    const isEmpty = minSupply.equals(UInt64.zero);
    const maximumSupply = Provable.if(
      isEmpty,
      UInt64.zero,
      UInt64.Unsafe.fromField(maximumSupplyField)
    );
    const supplyUpdate = AccountUpdate.create(
      this.address,
      this.deriveTokenId()
    );
    supplyUpdate.account.balance.requireBetween(minSupply, maximumSupply);
    // Nobody may buy below the reserve per token,
    // otherwise mint() and redeem() take MINA from the other holders
    const maxReserve = Provable.witness(UInt64, () => {
      const limit = (price.toBigInt() * minSupply.toBigInt()) / 10n ** 9n;
      const max = 2n ** 62n; // more than all the MINA
      return UInt64.from(limit < max ? limit : max);
    });
    maxReserve.value
      .mul(Field.from(10 ** 9))
      .assertLessThanOrEqual(
        price.value.mul(minSupply.value),
        "The price is lower than the reserve per token"
      );
    this.account.balance.requireBetween(
      UInt64.zero,
      Provable.if(isEmpty, UInt64.MAXINT(), maxReserve)
    );
    amount.assertLessThanOrEqual(UInt64.from(2n ** 62n));
    supplyUpdate.balanceChange = Int64.fromUnsigned(amount);
    const paymentField = Provable.witness(Field, () => {
      let payment = (price.toBigInt() * amount.toBigInt()) / 10n ** 9n;
      if (payment * 10n ** 9n !== price.toBigInt() * amount.toBigInt()) {
        payment++;
      }
      if (payment * 10n ** 9n < price.toBigInt() * amount.toBigInt()) {
        throw Error("Payment calculation failed");
      }
      return Field.from(payment);
    });
    paymentField
      .mul(Field.from(10 ** 9))
      .assertGreaterThanOrEqual(price.value.mul(amount.value));
    paymentField.assertLessThan(UInt64.MAXINT().value);
    const payment = UInt64.Unsafe.fromField(paymentField);

    const feePaymentField = Provable.witness(Field, () => {
      let feePayment = (payment.toBigInt() * fee.toBigint()) / 100_000n;
      if (feePayment * 100_000n !== payment.toBigInt() * fee.toBigint()) {
        feePayment++;
      }
      if (feePayment * 100_000n < payment.toBigInt() * fee.toBigint()) {
        throw Error("Fee calculation failed");
      }
      return Field.from(feePayment);
    });
    feePaymentField
      .mul(Field.from(100_000))
      .assertGreaterThanOrEqual(payment.value.mul(fee.value));
    feePaymentField.assertLessThan(UInt64.MAXINT().value);
    let feePayment = UInt64.Unsafe.fromField(feePaymentField);
    feePayment = Provable.if(
      feePayment.lessThan(UInt64.from(100_000_000)),
      UInt64.from(100_000_000),
      feePayment
    );

    const tokenUpdate = await token.mint(to, amount);
    const isNew = tokenUpdate.account.isNew.get();
    const totalPayment = payment
      .add(feePayment)
      .add(Provable.if(isNew, UInt64.from(1_000_000_000), UInt64.zero));
    buyerUpdate.account.balance.requireBetween(totalPayment, UInt64.MAXINT());
    buyerUpdate.balance.subInPlace(totalPayment);

    const refusedFee = await this.payFee(feePayment);
    this.balance.addInPlace(payment.add(refusedFee));
    this.emitEvent(
      "mint",
      new BondingMintEvent({
        to,
        amount,
        price,
        payment,
        fee: feePayment,
      })
    );
  }

  /**
   * Takes back tokens and pays their share of the reserve: `minReserve * amount / maxSupply`, minus the fee.
   *
   * @param minPrice - The lowest payment for 10^9 units before the fee, in nanomina.
   * @param minReserve - Get it from `redeemLimits()` before the transaction. The redemption fails if the reserve is lower.
   * @param maxSupply - Also from `redeemLimits()`. The redemption fails if the supply is higher.
   */
  @method async redeem(
    amount: UInt64,
    minPrice: UInt64,
    minReserve: UInt64,
    maxSupply: UInt64
  ) {
    const tokenAddress = this.token.getAndRequireEquals();
    const token = new BondingCurveFungibleToken(tokenAddress);

    this.account.balance.requireBetween(minReserve, UInt64.MAXINT());
    // With zero it would not limit the payment
    maxSupply.assertGreaterThan(UInt64.zero, "There are no tokens");
    maxSupply.assertGreaterThanOrEqual(amount);
    const supplyUpdate = AccountUpdate.create(
      this.address,
      this.deriveTokenId()
    );
    supplyUpdate.account.balance.requireBetween(UInt64.zero, maxSupply);
    supplyUpdate.balanceChange = Int64.fromUnsigned(amount).neg();

    // We avoid modular division that is not working in case there is remainder
    const paymentField = Provable.witness(Field, () =>
      Field.from(
        (minReserve.toBigInt() * amount.toBigInt()) / maxSupply.toBigInt()
      )
    );
    // We use assertLessThanOrEqual to handle the case when there is remainder
    paymentField
      .mul(maxSupply.value)
      .assertLessThanOrEqual(minReserve.value.mul(amount.value));
    paymentField.assertLessThan(Field.from(2n ** 62n));
    amount.value
      .mul(minPrice.value)
      .assertLessThanOrEqual(paymentField.mul(Field.from(10 ** 9)));
    const payment = UInt64.Unsafe.fromField(paymentField);
    const { fee, mintingIsAllowed } = BondingCurveParams.unpack(
      this.curve.getAndRequireEquals()
    );
    mintingIsAllowed.assertTrue(
      "Minting is disabled for this token, nothing to redeem"
    );
    let feePayment = Provable.witness(UInt64, () => {
      let feePayment = (payment.toBigInt() * fee.toBigint()) / 100_000n;
      if (feePayment * 100_000n !== payment.toBigInt() * fee.toBigint()) {
        feePayment++;
      }
      if (feePayment * 100_000n < payment.toBigInt() * fee.toBigint()) {
        throw Error("Fee calculation failed");
      }
      return UInt64.from(feePayment);
    });
    feePayment.value
      .mul(Field.from(100_000))
      .assertGreaterThanOrEqual(payment.value.mul(fee.value));
    feePayment = Provable.if(
      feePayment.lessThan(UInt64.from(100_000_000)),
      UInt64.from(100_000_000),
      feePayment
    );
    const seller = this.sender.getUnconstrained();
    const sellerUpdate = AccountUpdate.create(seller);
    const isNew = await Provable.witnessAsync(Bool, async () => {
      const { account } = await fetchAccount({
        publicKey: seller,
      });
      // without a Mina endpoint, on a local chain, only the ledger knows the account
      return Bool(account === undefined && !Mina.hasAccount(seller));
    });

    sellerUpdate.account.isNew.requireEquals(isNew);
    const accountCreationFee = Provable.if(
      isNew,
      UInt64.from(1_000_000_000),
      UInt64.zero
    );
    payment.assertGreaterThan(feePayment.add(accountCreationFee));
    sellerUpdate.requireSignature();
    sellerUpdate.body.useFullCommitment = Bool(true);
    const totalPayment = Provable.witness(UInt64, () => {
      if (
        payment.toBigInt() <
        feePayment.toBigInt() + accountCreationFee.toBigInt()
      ) {
        console.error(
          `The redeem amount ${
            Number(payment.toBigInt() / 10n ** 6n) / 1000
          } MINA is too low to cover the fee ${
            Number(feePayment.toBigInt() / 10n ** 6n) / 1000
          } MINA and account creation fee ${
            Number(accountCreationFee.toBigInt() / 10n ** 6n) / 1000
          } MINA for the account ${seller.toBase58()}`,
          {
            payment: payment.toBigInt(),
            feePayment: feePayment.toBigInt(),
            accountCreationFee: accountCreationFee.toBigInt(),
            minReserve: minReserve.toBigInt(),
            maxSupply: maxSupply.toBigInt(),
            amount: amount.toBigInt(),
            tokenAddress: tokenAddress.toBase58(),
            seller: seller.toBase58(),
            isNew: isNew.toBoolean(),
          }
        );
        throw Error(
          `The redeem amount ${
            Number(payment.toBigInt() / 10n ** 6n) / 1000
          } MINA is too low to cover the fee ${
            Number(feePayment.toBigInt() / 10n ** 6n) / 1000
          } MINA and account creation fee ${
            Number(accountCreationFee.toBigInt() / 10n ** 6n) / 1000
          } MINA for the account ${seller.toBase58()}`
        );
      }
      return UInt64.from(
        payment.toBigInt() -
          feePayment.toBigInt() -
          accountCreationFee.toBigInt()
      );
    });
    totalPayment.add(feePayment).add(accountCreationFee).assertEquals(payment);
    sellerUpdate.balance.addInPlace(totalPayment);
    const refusedFee = await this.payFee(feePayment);
    this.balance.subInPlace(payment.sub(refusedFee));
    await token.burn(seller, amount);
    this.emitEvent(
      "redeem",
      new BondingRedeemEvent({
        seller,
        amount,
        payment,
        minBalance: minReserve,
        maxSupply,
        fee: feePayment,
      })
    );
  }

  /**
   * Pays the fee to the fee master. If the fee master does not accept payments, the fee stays in the reserve,
   * so the fee master cannot lock the tokens. A fee master who changes the permissions of their account in every block
   * can still stop the transactions of an honest prover, who looks at the account before the block.
   *
   * The prover decides this, because a contract cannot check whether another account accepts payments.
   * The user pays the same fee in both cases, but the reserve belongs to all the holders. So somebody who has
   * most of the tokens and proves the transactions with changed code can get a part of the fee back later.
   * This costs the fee master, and never the other holders. The contract does not store the refused fees for the
   * fee master: every change of this state would stop all the other transactions in the block.
   *
   * @returns The refused fee, which stays in the reserve.
   */
  async payFee(fee: UInt64): Promise<UInt64> {
    const feeMaster = this.feeMaster.getAndRequireEquals();
    const isAccepted = await Provable.witnessAsync(Bool, () =>
      acceptsPayments(feeMaster)
    );
    const feeUpdate = AccountUpdate.createIf(isAccepted, feeMaster).value;
    feeUpdate.body.useFullCommitment = Bool(true);
    feeUpdate.balance.addInPlace(fee);
    return Provable.if(isAccepted, UInt64.zero, fee);
  }

  /**
   * The MINA of the curve, which belongs to the holders, and the supply that sets the price.
   * This function and the next two read the last known state of both accounts of the curve.
   * Fetch the accounts and call them before the transaction.
   */
  getReserveAndSupply(): { reserve: UInt64; supply: UInt64 } {
    return {
      reserve: Mina.getBalance(this.address),
      supply: Mina.getBalance(this.address, this.deriveTokenId()),
    };
  }

  /** The argument `minSupply` of `mint()`. It leaves room for other transactions in the same block. */
  mintLimit(price: UInt64): UInt64 {
    const { reserve, supply } = this.getReserveAndSupply();
    // with a lower supply, the reserve per token would be higher than the price
    const limit = (reserve.toBigInt() * 10n ** 9n) / price.toBigInt() + 1n;
    return limit < supply.toBigInt()
      ? UInt64.from((supply.toBigInt() + limit) / 2n)
      : supply;
  }

  /**
   * The arguments `minReserve` and `maxSupply` of `redeem()`.
   *
   * @param slippage - In units of 0.1%, for other transactions in the same block.
   * It is always deducted from the payment, also if nothing has changed.
   */
  redeemLimits(slippage: UInt32): { minReserve: UInt64; maxSupply: UInt64 } {
    slippage.assertLessThan(UInt32.from(1000));
    const { reserve, supply } = this.getReserveAndSupply();
    const part = slippage.toBigint();
    return {
      minReserve: UInt64.from(
        (reserve.toBigInt() * (1000n - part) + 999n) / 1000n
      ),
      maxSupply: UInt64.from((supply.toBigInt() * (1000n + part)) / 1000n),
    };
  }

  /**
   * In case the user burned tokens without calling the redeem method,
   * we need to sync the supply to the actual circulated supply
   */

  @method async sync() {
    const tokenAddress = this.token.getAndRequireEquals();
    const token = new BondingCurveFungibleToken(tokenAddress);
    const supplyUpdate = AccountUpdate.create(
      this.address,
      this.deriveTokenId()
    );
    const circulatingSupply = await token.getBalanceOf(tokenAddress);
    const totalSupply = supplyUpdate.account.balance.getAndRequireEquals();
    supplyUpdate.balanceChange = Int64.fromUnsigned(
      totalSupply.sub(circulatingSupply)
    ).neg();
  }

  ensureOwnerSignature() {
    const owner = this.owner.getAndRequireEquals();
    const update = AccountUpdate.createSigned(owner);
    update.body.useFullCommitment = Bool(true);
    return update;
  }

  @method.returns(Bool)
  public async canMint(_accountUpdate: AccountUpdate) {
    this.insideMint.requireEquals(Bool(true));
    this.insideMint.set(Bool(false));
    return Bool(true);
  }

  /** Another admin contract could mint tokens without a payment, and redeem them for the reserve. */
  @method.returns(Bool)
  public async canChangeAdmin(_admin: PublicKey) {
    return Bool(false);
  }

  /** Nobody could redeem the tokens during a pause. */
  @method.returns(Bool)
  public async canPause(): Promise<Bool> {
    return Bool(false);
  }

  @method.returns(Bool)
  public async canResume(): Promise<Bool> {
    this.ensureOwnerSignature();
    return Bool(true);
  }

  /** Another code of the token could create tokens without a payment. */
  @method.returns(Bool)
  public async canChangeVerificationKey(_vk: VerificationKey): Promise<Bool> {
    return Bool(false);
  }
}

/** Whether anybody can pay to this address without its signature. */
async function acceptsPayments(address: PublicKey): Promise<Bool> {
  await fetchAccount({ publicKey: address });
  if (!Mina.hasAccount(address)) return Bool(false);
  const { access, receive } = Mina.getAccount(address).permissions;
  return Bool(
    [access, receive].every(
      ({ constant, signatureSufficient }) =>
        constant.toBoolean() && signatureSufficient.toBoolean()
    )
  );
}

export const BondingCurveFungibleToken = FungibleTokenContract(
  FungibleTokenBondingCurveAdmin
);
