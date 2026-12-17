/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

//@ts-check

'use-strict';

const path = require("path");
const { execSync } = require("child_process");
const webpack = require("webpack");

/** The commit the bundles are built from, recorded in the folders the viewer mode writes. */
function fppToolsCommit() {
    try {
        const git = cmd => execSync(`git ${cmd}`, { cwd: __dirname, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
        return git("rev-parse HEAD") + (git("status --porcelain") === "" ? "" : " (with local changes)");
    } catch {
        return "unknown";
    }
}

/**@type {import('webpack').Configuration}*/
const commonConfig = {
    module: {
        rules: [
            {
                test: /\.tsx?$/,
                exclude: /node_modules/,
                use: ['ts-loader']
            },
            {
                test: /\.css$/i,
                use: ["style-loader", "css-loader"],
            },
        ]
    },
};

/**@type {import('webpack').Configuration}*/
const extensionConfig = {
    target: 'node',
    entry: './src/extension.ts',
    output: {
        path: path.resolve(__dirname, 'dist'),
        filename: 'extension.js',
        libraryTarget: "commonjs2",
        devtoolModuleFilenameTemplate: "../[resource-path]",
    },
    externals: {
        vscode: "commonjs vscode"
    },
    resolve: {
        extensions: ['.ts', '.js'],
    },
    module: {
        rules: [
            {
                test: /\.ts$/,
                exclude: /node_modules/,
                use: [
                    {
                        loader: 'ts-loader',
                    },
                ],
            },
            {
                test: /node_modules[\\|/](vscode-languageserver-types)/,
                use: { loader: 'umd-compat-loader' },
            },
        ],
    },
};

/**@type {import('webpack').Configuration}*/
const diagramWebviewConfig = {
    target: 'web',
    entry: './webview/src/main.ts',
    output: {
        path: path.resolve(__dirname, 'dist'),
        filename: 'webview.js',
        devtoolModuleFilenameTemplate: "../[resource-path]",
    },
    // The webview runs under a Content Security Policy that forbids `unsafe-eval`.
    // Webpack's development default (`devtool: 'eval'`) wraps every module in
    // `eval()`, which the CSP rejects. Use a real source map (no eval) instead.
    devtool: 'nosources-source-map',
    resolve: {
        extensions: ['.ts', '.js', '.tsx']
    },
    ...commonConfig,
};

/**@type {import('webpack').Configuration}*/
const stateMachineWebviewConfig = {
    target: 'web',
    entry: './webview-sm/src/main.ts',
    output: {
        path: path.resolve(__dirname, 'dist'),
        filename: 'sm-webview.js',
        devtoolModuleFilenameTemplate: "../[resource-path]",
    },
    // Same CSP constraint as the sprotty webview: no `eval` devtool.
    devtool: 'nosources-source-map',
    resolve: {
        extensions: ['.ts', '.js']
    },
    ...commonConfig,
};

/**@type {import('webpack').Configuration}*/
const renderCliConfig = {
    target: 'node',
    entry: './cli/src/main.ts',
    output: {
        path: path.resolve(__dirname, 'dist'),
        filename: 'fpp-diagram-render.js',
        devtoolModuleFilenameTemplate: "../[resource-path]",
    },
    plugins: [
        new webpack.BannerPlugin({ banner: '#!/usr/bin/env node', raw: true }),
        new webpack.DefinePlugin({ __FPP_TOOLS_COMMIT__: JSON.stringify(fppToolsCommit()) }),
    ],
    resolve: {
        extensions: ['.ts', '.js'],
    },
    module: {
        rules: [
            {
                test: /\.ts$/,
                exclude: /node_modules/,
                use: [{ loader: 'ts-loader', options: { configFile: path.resolve(__dirname, 'cli/tsconfig.json') } }],
            },
            // The viewer's page and stylesheet are written out by `--viewer`.
            {
                test: /viewer[\\/][^\\/]+\.(html|css)$/,
                type: 'asset/source',
            },
        ],
    },
};

/**
 * The page script of the stand-alone viewer (`fpp-diagram-render --viewer`):
 * the webview's sprotty container and the extension's ELK layout in one file
 * that a browser loads from `file://`. Always minified and without a devtool,
 * so the copy `--viewer` puts in a delivery folder has no `eval` in either mode.
 */
/**@type {import('webpack').Configuration}*/
const viewerConfig = {
    target: 'web',
    entry: './viewer/src/main.ts',
    output: {
        path: path.resolve(__dirname, 'dist'),
        filename: 'fpp-diagram-viewer.js',
        // Without this webpack's runtime finds the global object with `new Function`.
        environment: { globalThis: true },
    },
    devtool: false,
    optimization: { minimize: true, splitChunks: false },
    performance: { hints: false },
    resolve: {
        extensions: ['.ts', '.js', '.tsx'],
        // elkjs loads `web-worker` only when asked for a worker under node.
        fallback: { 'web-worker': false },
    },
    module: {
        rules: [
            {
                test: /\.tsx?$/,
                exclude: /node_modules/,
                use: [{ loader: 'ts-loader', options: { configFile: path.resolve(__dirname, 'viewer/tsconfig.json') } }],
            },
            {
                test: /\.css$/i,
                use: ["style-loader", "css-loader"],
            },
        ],
    },
};

module.exports = [
    extensionConfig,
    diagramWebviewConfig,
    stateMachineWebviewConfig,
    renderCliConfig,
    viewerConfig
];
