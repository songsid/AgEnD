import {rmSync,cpSync,chmodSync} from 'node:fs';
rmSync('dist',{force:true,recursive:true});
cpSync('src','dist',{recursive:true});
chmodSync('dist/cli.js',0o755);
