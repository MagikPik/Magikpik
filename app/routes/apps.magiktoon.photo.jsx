/**
 * POST /apps/magiktoon/photo
 *
 * Only reached when the app proxy `url` is configured with a path of its own.
 * Same handler as `/photo`.
 */
export { storefrontPhotoAction as action } from "../lib/customer-photo.server";
