/* tslint:disable */
/* eslint-disable */

export class Mls {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Stages a commit that adds the given key packages (frames). Answer: two frames, the commit and the
     * welcome. The group is not in the new epoch until `merge_pending`; if the server turned the commit
     * down, `discard_pending`.
     */
    add_members(group_id: Uint8Array | number[], key_packages: Uint8Array | number[]): Uint8Array;
    certificate(): Uint8Array;
    /**
     * Stages a commit that only renews the sender's keys. Answer: one frame, the commit.
     */
    commit(group_id: Uint8Array | number[]): Uint8Array;
    create_group(group_id: Uint8Array | number[]): void;
    discard_pending(group_id: Uint8Array | number[]): void;
    /**
     * Forgets the commit `process` staged, if there is one.
     */
    discard_staged(): void;
    /**
     * Seals one message for the group.
     */
    encrypt(group_id: Uint8Array | number[], plaintext: Uint8Array | number[]): Uint8Array;
    epoch(group_id: Uint8Array | number[]): bigint;
    /**
     * The MLS exporter (RFC 9420, section 8.5): `length` secret bytes of the epoch the group is in, bound to `label` and
     * `context`. Every member of that epoch gets the same bytes. A commit that is only staged does not move the epoch, and a
     * device that was taken out of the group gets an error.
     */
    export_secret(group_id: Uint8Array | number[], label: string, context: Uint8Array | number[], length: number): Uint8Array;
    /**
     * The whole state as one blob. The caller encrypts it before it is kept anywhere.
     */
    export_state(): Uint8Array;
    has_group(group_id: Uint8Array | number[]): boolean;
    has_identity(): boolean;
    has_pending(group_id: Uint8Array | number[]): boolean;
    /**
     * Makes the device's signing key and credential, once. `identity` is the device id, as bytes.
     * Returns the certificate: the identity and the public signing key, as two frames.
     */
    init_identity(identity: Uint8Array | number[]): Uint8Array;
    /**
     * Checks a key package (its signature, its lifetime, its ciphersuite) and says whose it is. Answer: two
     * frames, the identity in its credential and its public signing key, so the caller can compare them with the
     * device's certificate.
     */
    inspect_key_package(key_package: Uint8Array | number[]): Uint8Array;
    /**
     * Joins the group a welcome is for. Answer: the group id. `again` names a group this device still holds from before it was
     * taken out of it: a welcome to that group replaces what is held. A welcome to any other group that is held is refused.
     */
    join(welcome: Uint8Array | number[], again?: Uint8Array | number[] | null): Uint8Array;
    /**
     * `count` new key packages, each as two frames: its reference (the hash) and the key package.
     */
    key_packages(count: number, last_resort: boolean): Uint8Array;
    /**
     * The leaves of the group's tree (two frames each, see `put_leaf`): the device a leaf's credential names is only a name, and
     * the key says whether it is that device.
     */
    leaves(group_id: Uint8Array | number[]): Uint8Array;
    /**
     * The identities (device ids) in the group, one frame each.
     */
    members(group_id: Uint8Array | number[]): Uint8Array;
    merge_pending(group_id: Uint8Array | number[]): bigint;
    /**
     * Applies the commit `process` staged and answers the epoch the group is in then.
     */
    merge_staged(): bigint;
    /**
     * A new, empty module, or one restored from `export_state`.
     */
    constructor(state?: Uint8Array | number[] | null);
    /**
     * Reads a message of the group. Answer: a kind byte, then what the kind carries. 0 application: the plaintext. 1 commit,
     * 2 commit that takes this device out of the group: three frames of leaves (the committer's, the added, the removed; each
     * leaf is two frames, identity and signature key). 3 proposal, which is not kept. 4 this device's own message.
     *
     * A commit is only staged: the group and `export_state` are as before until `merge_staged`, and `discard_staged` (or the
     * next `process`) forgets it.
     */
    process(group_id: Uint8Array | number[], message: Uint8Array | number[]): Uint8Array;
    /**
     * Stages a commit that removes the devices with these identities (frames). Answer: one frame, the commit.
     */
    remove_members(group_id: Uint8Array | number[], identities: Uint8Array | number[]): Uint8Array;
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_mls_free: (a: number, b: number) => void;
    readonly mls_add_members: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly mls_certificate: (a: number, b: number) => void;
    readonly mls_commit: (a: number, b: number, c: number, d: number) => void;
    readonly mls_create_group: (a: number, b: number, c: number, d: number) => void;
    readonly mls_discard_pending: (a: number, b: number, c: number, d: number) => void;
    readonly mls_discard_staged: (a: number) => void;
    readonly mls_encrypt: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly mls_epoch: (a: number, b: number, c: number, d: number) => void;
    readonly mls_export_secret: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => void;
    readonly mls_export_state: (a: number, b: number) => void;
    readonly mls_has_group: (a: number, b: number, c: number) => number;
    readonly mls_has_identity: (a: number) => number;
    readonly mls_has_pending: (a: number, b: number, c: number, d: number) => void;
    readonly mls_init_identity: (a: number, b: number, c: number, d: number) => void;
    readonly mls_inspect_key_package: (a: number, b: number, c: number, d: number) => void;
    readonly mls_join: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly mls_key_packages: (a: number, b: number, c: number, d: number) => void;
    readonly mls_leaves: (a: number, b: number, c: number, d: number) => void;
    readonly mls_members: (a: number, b: number, c: number, d: number) => void;
    readonly mls_merge_pending: (a: number, b: number, c: number, d: number) => void;
    readonly mls_merge_staged: (a: number, b: number) => void;
    readonly mls_new: (a: number, b: number, c: number) => void;
    readonly mls_process: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly mls_remove_members: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly __wbindgen_export: (a: number) => void;
    readonly __wbindgen_export2: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
    readonly __wbindgen_export3: (a: number, b: number) => number;
    readonly __wbindgen_export4: (a: number, b: number, c: number) => void;
    readonly __wbindgen_export5: (a: number) => void;
    readonly __wbindgen_export6: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
