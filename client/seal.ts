// For the frontend: encrypts messages on the user's device before they go to /api/infer.
export { sealRequest, openResponse, SCHEME } from '../src/seal.ts'
export type { Envelope, Sealed } from '../src/seal.ts'
