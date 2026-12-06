const fs=require('node:fs'),path=require('node:path');
const root=process.env.KAFU_TEST_ROOT||path.resolve(__dirname,'../..');
const names={check:'需核对',review:'待审核',m4:'M4修改的版本/需核对-M4'};
function sourcePath(folder,name){const base=fs.existsSync(path.join(root,folder))?folder:names[folder];if(!base)throw Error('Unknown source '+folder);return path.join(root,base,name);}
function readSource(folder,name){
 if(folder==='review-before'&&!fs.existsSync(path.join(root,folder)))return require('node:child_process').execFileSync('git',['show','b5f1bde:待审核/'+name],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']});
 return fs.readFileSync(sourcePath(folder,name),'utf8');
}
module.exports={root,sourcePath,readSource};
