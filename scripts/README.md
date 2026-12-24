# MQTTX Utility Scripts

This directory contains utility scripts that help with development, build processes, and fixing compatibility issues in dependencies.

## Available Scripts

### 1. gen-version.js

A version generator script that updates version information before builds.

**Function**: Creates a version file with the current application version from package.json. This ensures that the application displays the correct version information at runtime.

**When to run**:

- Before building the application
- After changing the version in package.json
- This script is automatically run during the build process

### 2. patch-monaco-clipboard.js

Fixes clipboard functionality in Monaco Editor when running in Electron.

**Problem**: Monaco Editor doesn't properly detect Electron's renderer process as a web environment, causing clipboard functionality (especially paste) to fail. This issue became more prominent with Electron 34+ where execCommand('paste') support was dropped.

**Solution**: This patch removes the `platform.isWeb` check in the clipboard.js file, allowing clipboard operations to work in Electron regardless of platform detection.

**Related Issue**: [monaco-editor#4855](https://github.com/microsoft/monaco-editor/issues/4855)

**What it modifies**:

- Changes the condition `if (!result && platform.isWeb)` to `if (!result)` in Monaco's clipboard implementation
- Adds comments explaining the patch for future reference

### 3. patch-typeorm-uml.js

Fixes an issue in `typeorm-uml` where `relationMetadata` can be undefined when running `yarn db:diagram`.

### 4. check-commit-message.js

Validates commit messages against the repository commit conventions (used by Husky `commit-msg` hook and PR policy CI).

## How to Use

Most scripts run automatically at appropriate times through npm/yarn scripts in package.json.

The patch scripts run automatically after `yarn install` through the `postinstall` script in package.json.

If you need to run them manually:

```bash
# Generate version info
node scripts/gen-version.js

# Run Monaco Editor clipboard patch
node scripts/patch-monaco-clipboard.js

# Run typeorm-uml patch
node scripts/patch-typeorm-uml.js
```

## When to Run Patches

- After installing or updating dependencies
- If you encounter clipboard issues in Monaco Editor
- If `yarn db:diagram` fails with a `relationMetadata` error
- If you see version information missing in the application
