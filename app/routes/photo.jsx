/**
 * POST /photo
 *
 * The path the app receives once Shopify has stripped the proxy prefix.
 * Same handler as `/apps/magiktoon/photo`.
 */
export { storefrontPhotoAction as action } from "../lib/customer-photo.server";
