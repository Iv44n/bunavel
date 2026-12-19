/**
 * Route metadata set by @Serialize(), so documentation tools can read what is sent: the
 * outermost one on the controller, and the outermost one on the method.
 */
export const SERIALIZE_CONTROLLER = Symbol.for('bunavel:serialize:controller');
export const SERIALIZE_METHOD = Symbol.for('bunavel:serialize:method');
