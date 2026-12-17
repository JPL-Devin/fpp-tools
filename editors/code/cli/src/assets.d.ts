/** Page assets of the stand-alone viewer, bundled into the CLI as text. */
declare module "*.html" {
    const text: string;
    export default text;
}
declare module "*.css" {
    const text: string;
    export default text;
}
/** The fpp-tools commit the bundle was built from (webpack DefinePlugin). */
declare const __FPP_TOOLS_COMMIT__: string;
