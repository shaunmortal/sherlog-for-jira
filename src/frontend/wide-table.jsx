import React from 'react';
import { Box, DynamicTable, xcss } from '@forge/react';

// relative, so the words a link hides for screen readers ("opens new window", drawn 1 px wide and positioned) stay in
// the box rather than widening the page
const scroll = xcss({ overflowX: 'auto', position: 'relative' });

/** A DynamicTable that keeps at least `minWidth`, wide enough for its columns' words, and scrolls sideways in a box of
    its own when the page is narrower, as WCAG 1.4.10 allows a data table: in a 320 px panel its columns are not
    squeezed until a lozenge is cut short and words run over each other. */
export function WideTable({ minWidth, ...table }) {
  return (
    <Box xcss={scroll}>
      <Box xcss={xcss({ minWidth })}>
        <DynamicTable {...table} />
      </Box>
    </Box>
  );
}
