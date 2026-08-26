const fs = require('fs');
const path = require('path');

// 使用简单的方法创建占位图标
// 这里我们直接复制一个简单的蓝色16x16 PNG图标的base64

const sizes = [16, 32, 48, 128];

// 最简单的1x1蓝色PNG（通过工具生成的最小有效PNG）
// 实际项目中请用设计工具生成真实图标
const minimalPng16 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAMElEQVR42mNgGDKAkZGRgZGR0f9/RkZGRv//GRgYGBkZGf3//0dGRgZGRv//GQEAvegFC+xbdmEAAAAASUVORK5CYII=', 'base64');

sizes.forEach(size => {
  const iconPath = path.join(__dirname, `icon${size}.png`);
  fs.writeFileSync(iconPath, minimalPng16);
  console.log('Created:', iconPath);
});

console.log('Done! Replace these with proper icons for production.');
