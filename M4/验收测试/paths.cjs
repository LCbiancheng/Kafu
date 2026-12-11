const fs=require('node:fs'),path=require('node:path');
const root=process.env.KAFU_TEST_ROOT||path.resolve(__dirname,'..');
const names={check:'需核对',review:'待审核'};
function sourcePath(folder,name){return path.join(root,fs.existsSync(path.join(root,folder))?folder:names[folder],name);}
function readSource(folder,name){return fs.readFileSync(sourcePath(folder,name),'utf8');}
module.exports={root,sourcePath,readSource};
