// 행정동 경계 GeoJSON에서 서울 행정동만 골라 중심 좌표 JSON으로 줄인다. 1회용.
// 사용: npx ts-node scripts/build-seoul-dong.ts <geojson 경로>
import fs from 'fs';
import path from 'path';

type Feature = { properties: { adm_nm: string }; geometry: { type: string; coordinates: any } };

// ponytail: 바깥 고리 꼭짓점 평균. 진짜 무게중심과 조금 다르지만 "가까운 지점" 판단에는 충분.
function centroid(geometry: Feature['geometry']): { lat: number; lng: number } {
  const ring: number[][] =
    geometry.type === 'Polygon' ? geometry.coordinates[0] : geometry.coordinates[0][0];
  const lng = ring.reduce((s, p) => s + p[0], 0) / ring.length;
  const lat = ring.reduce((s, p) => s + p[1], 0) / ring.length;
  return { lat: Number(lat.toFixed(5)), lng: Number(lng.toFixed(5)) };
}

const src = process.argv[2];
const geo = JSON.parse(fs.readFileSync(src, 'utf8')) as { features: Feature[] };
const out = geo.features
  .filter((f) => f.properties.adm_nm.startsWith('서울특별시 '))
  .map((f) => {
    const [, gu, name] = f.properties.adm_nm.split(' ');
    return { gu, name, ...centroid(f.geometry) };
  })
  .sort((a, b) => (a.gu + a.name).localeCompare(b.gu + b.name, 'ko'));

const dest = path.join(__dirname, '..', 'data', 'seoul_dong.json');
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, JSON.stringify(out, null, 0).replace(/},{/g, '},\n{') + '\n');
console.log(`서울 행정동 ${out.length}개 → ${dest}`);
