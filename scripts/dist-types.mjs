// Completes dist/ after `tsc`: copies the hand-written declarations and gives every relative specifier in the
// declarations an explicit `.js` extension - without it `moduleResolution: nodenext` consumers get `any`.
import { copyFileSync, globSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve( import.meta.dirname, '..' );
const dist = join( root, 'dist' );

for( const f of [ 'index.d.ts', 'types.d.ts' ] ) copyFileSync( join( root, 'src', f ), join( dist, f ) );

for( const f of globSync( '**/*.d.ts', { cwd: dist } ) ){
    const path = join( dist, f );
    const text = readFileSync( path, 'utf8' );
    writeFileSync( path, text.replace( /((?:\bfrom\s+|\bimport\(\s*)(['"])\.\.?\/[^'"]+?)(?<!\.js)\2/g, '$1.js$2' ) );
}
