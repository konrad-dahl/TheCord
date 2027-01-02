/**
 * What the identity layer refuses with. Each carries its own `name`, which is what survives the trip from the worker to the page
 * (an error crosses it as a name and a message), so a screen tells them apart by `name`.
 */
export class KeyChangedError extends Error {
  constructor(public userId: string) {
    super("A contact's identity key has changed since it was first seen. Compare safety numbers, then accept the change.");
    this.name = "KeyChangedError";
  }
}

/** The server offered a device that its person's signed key log does not stand behind, or a certificate or a key package that does not check. */
export class DeviceNotCertifiedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeviceNotCertifiedError";
  }
}

/** A device published a key package that cannot be used. It keeps that device out, and not the person's others. */
export class KeyPackageRefusedError extends DeviceNotCertifiedError {
  constructor(message: string) {
    super(message);
    this.name = "KeyPackageRefusedError";
  }
}

/** A group holds devices this client cannot tie to their people's signed device lists: nothing is sent to it. */
export class UnverifiedDeviceError extends Error {
  constructor(public deviceIds: string[]) {
    super(`The group holds ${deviceIds.length} device${deviceIds.length === 1 ? "" : "s"} no signed device list stands behind`);
    this.name = "UnverifiedDeviceError";
  }
}

/** Nobody this device can believe has approved this person, with the identity key they have now, for the server's group (admission.ts). */
export class NotApprovedError extends Error {
  constructor(public userId: string) {
    super("No owner or moderator has approved this person for the server's encrypted group");
    this.name = "NotApprovedError";
  }
}

/**
 * A change to a group that this device would not apply: made by someone who may not make it, saying something that is not so, or
 * not a change at all. The group stays where it was on this device, which follows it no further.
 */
export class RefusedChangeError extends Error {
  constructor(
    public groupId: string,
    reason: string,
  ) {
    super(`A change to the group was refused: ${reason}`);
    this.name = "RefusedChangeError";
  }
}

/**
 * The server's rules refuse what this person sends to the group: a guest of a read-only server, or a time-out; or it has no
 * room for it (`isStorageRefusal`). The message is the server's own word for it, which the page translates.
 */
export class PostRefusedError extends Error {
  readonly status = 403;
  constructor(message: string) {
    super(message);
    this.name = "PostRefusedError";
  }
}

/** The key log of this person names an identity this device does not hold: someone replaced it (or the person started over elsewhere). */
export class IdentityReplacedError extends Error {
  constructor(message = "The key log names another identity than the one this device holds") {
    super(message);
    this.name = "IdentityReplacedError";
  }
}

/** The recovery key is not in place until the person has confirmed that losing every device and the key loses the history. */
export class RecoveryAcknowledgementRequired extends Error {
  constructor() {
    super("The recovery key has to be acknowledged: losing every device and the key loses the history");
    this.name = "RecoveryAcknowledgementRequired";
  }
}

/** This device is not set up (or not yet certified) for what was asked. `open()` says which step is next. */
export class SetupRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SetupRequiredError";
  }
}

/** What a restore found: the stored secrets are not the identity the key log names. */
export class RestoreMismatchError extends Error {
  constructor() {
    super("The restored identity is not the one the key log names");
    this.name = "RestoreMismatchError";
  }
}
