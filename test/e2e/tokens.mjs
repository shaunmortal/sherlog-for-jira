import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// The design tokens UI Kit's components are built on: @atlaskit/tokens as @forge/react's own component types depend on
// it (@atlaskit/forge-react-types), its light and dark themes, type, spacing and radii, as Atlassian's setGlobalTheme
// loads them. Each theme module's default export is its CSS.
const forgeTypes = createRequire(createRequire(require.resolve('@forge/react')).resolve('@atlaskit/forge-react-types/package.json'));
const tokens = createRequire(forgeTypes.resolve('@atlaskit/tokens/package.json'));
const THEMES = ['light', 'dark', 'typography', 'spacing', 'shape'];
export const TOKENS_CSS = THEMES.map((t) => tokens(`@atlaskit/tokens/dist/cjs/artifacts/themes/atlassian-${t}.js`).default).join('\n');
