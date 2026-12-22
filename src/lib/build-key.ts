/**
 * The owner's public key for the signed build, as the README prints it (Ed25519, base64 of its SPKI), and where to read the
 * README's copy and the steps to check a build. BuildInfo compares the key the browser pinned with this copy. The copy ships in
 * the pinned bundle, so it is not what the person should trust alone: the README on GitHub is the copy to compare with, and
 * src/__tests__/build-key.test.ts fails when this line and the README's differ.
 */
export const README_BUILD_KEY = "MCowBQYDK2VwAyEAV6FrC+Cpogt5OtSQoganygYvUf51l9ioOua3nyo772Y=";
export const README_BUILD_KEY_URL = "https://github.com/konrad-dahl/TheCord#the-chat-origin-and-the-signed-build";
export const BUILD_VERIFICATION_URL = "https://github.com/konrad-dahl/TheCord/blob/main/docs/build-verification.md";
