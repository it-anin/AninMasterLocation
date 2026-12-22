# API กลางสำหรับค้นตำแหน่งสินค้า

ให้ backend ของโปรเจ็กต์อื่นเรียก API ของ AninMaster Location แล้วรับตำแหน่งล่าสุดจาก Supabase
ไม่ต้องสำเนาข้อมูล และไม่ต้องส่ง Supabase key ให้โปรเจ็กต์ที่มาเชื่อมต่อ

```text
backend ของโปรเจ็กต์อื่น
  → GET /api/locations + Bearer API key
  → Vercel Function
  → อ่าน anin_loc.v_barcode_lookup ใน Supabase
  → JSON ตำแหน่งสินค้า
```

## 1. เตรียมโปรเจ็กต์

ใช้ checkout เดิม ถ้ายังไม่มีจึง clone:

```bash
git clone https://github.com/it-anin/AninMasterLocation.git
cd AninMasterLocation
```

ใช้ **Node.js 24** และติดตั้ง dependency ตาม lockfile:

```bash
node --version
npm ci
npm run test:api
npm run build
```

ไม่ต้องติดตั้ง API framework หรือสร้างฐานข้อมูลใหม่ คำสั่ง `test:api` ใช้ข้อมูลจำลอง
ไม่อ่าน/เขียนฐานข้อมูลจริง ส่วน `build` ตรวจ TypeScript และ build เว็บเดิม

ไฟล์ที่เกี่ยวข้อง:

| ไฟล์ | หน้าที่ |
|---|---|
| `api/locations.mjs` | จุดรับคำขอที่ Vercel รันให้ |
| `server/locations.mjs` | ตรวจ API key, ตรวจคำขอ, อ่านตำแหน่ง และจัดรูปแบบผลลัพธ์ |
| `scripts/dev-api.mjs` | รัน API บนเครื่องโดยไม่ต้องเชื่อมบัญชี Vercel |
| `tests/locations.test.mjs` | ทดสอบ HTTP, สิทธิ์, รูปแบบข้อมูล และความล้มเหลวของฐานข้อมูล |
| `vercel.json` | แยกเส้นทาง `/api` ออกจาก SPA fallback ของเว็บ |

## 2. สร้าง API key แยกแต่ละโปรเจ็กต์

รันคำสั่งนี้บนเครื่องที่ไว้ใจได้ **หนึ่งครั้งต่อโปรเจ็กต์**:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

นำผลลัพธ์ไปเก็บใน secret manager หรือ environment settings ของ backend ที่เรียกใช้
อย่า commit, ใส่ใน URL, ส่งในแชต หรือใส่ตัวแปร `VITE_*` / `NEXT_PUBLIC_*`
เพราะตัวแปรเหล่านั้นถูกส่งไปถึงเบราว์เซอร์

API รับ key ยาว 32–256 ตัวอักษร โดยใช้ `A-Z`, `a-z`, `0-9`, `_`, `-`
ชื่อโปรเจ็กต์ใช้ชุดตัวอักษรเดียวกัน ยาว 1–64 ตัว และ key ของแต่ละโปรเจ็กต์ต้องไม่ซ้ำกัน

## 3. ตั้งค่าบนเครื่อง

สร้างไฟล์ **`.env.local`** ที่ root ของโปรเจ็กต์ (เป็นไฟล์ที่ Git ignore อยู่แล้ว)
ถ้ามีไฟล์นี้อยู่ ให้เพิ่มเฉพาะค่าที่ยังไม่มี อย่าเขียนทับค่าของเดิม:

```dotenv
SUPABASE_URL=https://sntxojhhtxfrwprmhrhy.supabase.co
SUPABASE_ANON_KEY=<public anon key จาก Supabase Dashboard>
LOCATION_API_KEYS={"project-a":"<key ที่สร้างในขั้นตอน 2>","project-b":"<อีก key หนึ่ง>"}
```

แทน `<...>` ด้วยค่าจริง ไม่ต้องใส่อัญประกาศครอบ JSON ทั้งก้อนใน Vercel
ถ้าใช้ไฟล์ env ให้เขียน JSON บรรทัดเดียวตามตัวอย่าง
ถ้าเชื่อมต่อเพียงโปรเจ็กต์เดียว ให้ใส่เพียงสมาชิก `project-a`

API ใช้ `SUPABASE_URL` / `SUPABASE_ANON_KEY` ก่อน ถ้าไม่ได้ตั้งจะใช้
`VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` เดิมของเว็บแทนได้
ต้องใช้ URL และ anon key จาก Supabase โปรเจ็กต์เดียวกัน
**ไม่ใช้ `SUPABASE_SERVICE_KEY` และไม่ต้องสร้าง service-role key**

สำหรับเว็บเดิม ยังคงต้องมี `VITE_SUPABASE_URL` และ `VITE_SUPABASE_ANON_KEY`
ตาม `.env.example` ส่วน API key ใหม่ไม่มีคำนำหน้า `VITE_` และไม่ถูกฝังใน bundle ของเว็บ

## 4. รัน API บนเครื่องและทดสอบข้อมูลจริง

```bash
npm run dev:api
```

คำสั่งนี้โหลด `.env` แล้ว `.env.local` โดยค่าจาก process environment มีลำดับสูงสุด
API ฟังที่พอร์ต **3001** บน loopback เท่านั้น เปลี่ยนพอร์ตได้ด้วย `LOCATION_API_PORT`
ตัวรันรองรับ proxy ที่ตั้งไว้ใน environment และยังตรวจ TLS ตามปกติ

เปิดอีก terminal แล้วอ่าน key เข้า environment เพื่อลดการทิ้ง key ไว้ใน shell history
(ตัวอย่างต่อไปนี้ใช้ Bash / Git Bash):

```bash
read -rsp 'API key: ' LOCATION_API_KEY
export LOCATION_API_KEY
echo

curl --get --include \
  'http://127.0.0.1:3001/api/locations' \
  --data-urlencode 'barcode=8851467011175' \
  -H "Authorization: Bearer $LOCATION_API_KEY"

curl --get --include \
  'http://127.0.0.1:3001/api/locations' \
  --data-urlencode 'sku=S00126' \
  -H "Authorization: Bearer $LOCATION_API_KEY"
```

ส่ง **barcode หรือ sku เพียงอย่างเดียว** ค้นแบบตรงตัวและแยกตัวพิมพ์เล็ก/ใหญ่
API ไม่ค้นชื่อหรือ SKU แบบขึ้นต้นด้วยเหมือนหน้าค้นหา และไม่แปลงรหัสเป็นตัวเลข
จึงรักษาเลขศูนย์นำหน้าและรองรับรหัสสั้น/ตัวอักษร เช่น `A001`, `S00126`

ถ้าต้องเปิดเว็บด้วย ให้รัน `npm run dev` ในอีก terminal
**Vite ที่พอร์ต 5173 ไม่ได้รัน Vercel Functions** จึงต้องเรียก API ท้องถิ่นที่พอร์ต 3001
เปลี่ยนค่า env แล้วหยุด/เริ่มตัวรัน API ใหม่

ก่อนใช้งานจริง ให้ตรวจอย่างน้อย:

- key ถูกต้อง + รหัสที่มีจริง → `200` และ SKU/ตำแหน่งตรงกับเว็บ
- ไม่ส่ง key หรือส่ง key ผิด → `401`
- ส่ง barcode และ sku พร้อมกัน → `400`
- รหัสที่ไม่มีจริง → `404`
- สินค้ามีจริงแต่ยังไม่มีตำแหน่ง → `200` และ `location: null`
- สินค้าเดียวกันคนละบาร์โค้ด/หน่วย → ได้ SKU และตำแหน่งเดียวกัน

## 5. ตั้งค่าที่ Vercel

ใช้โปรเจ็กต์เดิม **`anin-masterlocation`** ใน team `it-anin's projects`
ที่เชื่อมกับ repository นี้อยู่แล้ว:

1. ไปที่ **Settings → Build and Deployment** ตรวจ Node.js เป็น **24.x**
   ใช้ Vite preset, Build Command `npm run build`, Output Directory `dist` ตามเดิม
2. ไปที่ **Settings → Environment Variables** เพิ่ม:

   | ชื่อ | ค่าที่ใส่ |
   |---|---|
   | `LOCATION_API_KEYS` | JSON บรรทัดเดียว เช่น `{"project-a":"ค่าจริงที่สร้างเอง"}` |
   | `SUPABASE_URL` | Project URL; ข้ามได้ถ้ามี `VITE_SUPABASE_URL` อยู่แล้ว |
   | `SUPABASE_ANON_KEY` | Public anon key; ข้ามได้ถ้ามี `VITE_SUPABASE_ANON_KEY` อยู่แล้ว |

   เลือก **Production** สำหรับระบบจริง ถ้าต้องการทดสอบ Preview ให้ตั้งค่าที่ Preview ด้วย
   แนะนำแยก API key สำหรับ Preview กับ Production
   รักษาค่า `VITE_*` และ `VITE_LOCATION_SHEET_URL` ของเว็บเดิมไว้
3. ตรวจ diff แล้ว commit ไฟล์โค้ด API, tests, scripts, docs, package files,
   `.env.example` และ `vercel.json` ผ่าน workflow Git ปกติ
   **ห้ามเพิ่ม `.env`, `.env.local`, CSV หรือ APK**
4. เมื่อโค้ดเข้า branch **`master`** Vercel จะ deploy ตามการเชื่อม GitHub เดิม
   ถ้า deployment เดิม build ก่อนเพิ่ม env ให้ **Redeploy หลังตั้งค่า**
5. ในหน้าของ deployment ตรวจว่า build ผ่าน และมี Function `/api/locations`
   จากนั้นทดสอบ endpoint บนโดเมนจริงตามขั้นตอนถัดไป

ไม่ต้องรัน migration, import ข้อมูล หรือแก้ schema `public`
API ใช้ view `anin_loc.v_barcode_lookup` ที่เว็บใช้อยู่แล้ว
ถ้า view/permission/exposed schema ไม่พร้อม ให้ตรวจใน Supabase Dashboard
โดยไม่รัน migration ของระบบจริงซ้ำโดยอัตโนมัติ

## 6. เรียกจากโปรเจ็กต์อื่น

เปลี่ยน URL ของ curl ในขั้นตอน 4 เป็น:

```text
https://anin-masterlocation.vercel.app/api/locations
```

ตัวอย่าง **Node.js backend** ของอีกโปรเจ็กต์:

```js
const url = new URL('https://anin-masterlocation.vercel.app/api/locations');
url.searchParams.set('sku', 'S00126');

const response = await fetch(url, {
  headers: {
    Authorization: `Bearer ${process.env.ANIN_LOCATION_API_KEY}`,
  },
  signal: AbortSignal.timeout(12000),
});
const result = await response.json();

if (!response.ok) {
  // 404 = ไม่พบสินค้า, 503 = ฐานข้อมูลไม่พร้อม ไม่ใช่ไม่มีตำแหน่ง
  throw new Error(`Location API ${response.status}: ${result.error.code}`);
}

console.log(result.data.location);
```

ตัวอย่างการดึงหลาย SKU พร้อมกัน (สูงสุด 1,000 SKU ต่อครั้ง — เช่น ตอนอัปโหลด Picklist ใน `WH-Branch`):

```js
const response = await fetch('https://anin-masterlocation.vercel.app/api/locations', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${process.env.ANIN_LOCATION_API_KEY}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ skus: ['700066', '700583', 'S00126'] }),
  signal: AbortSignal.timeout(12000),
});
const result = await response.json();

if (!response.ok) {
  // 503 = ฐานข้อมูลไม่พร้อม ห้ามตีความเป็นไม่มีตำแหน่ง
  throw new Error(`Location API ${response.status}: ${result.error.code}`);
}

console.log(result.data.locations['700066']?.location ?? null);
```

ตั้ง `ANIN_LOCATION_API_KEY` บน **backend ของโปรเจ็กต์ที่เรียก** ให้ตรงกับ key ของโปรเจ็กต์นั้น
ไม่ต้องส่ง Supabase key ให้โปรเจ็กต์อื่น
API นี้ออกแบบสำหรับ backend-to-backend และไม่เปิด CORS สำหรับการเรียกตรงจากเบราว์เซอร์
หากระบบอื่นเป็นเว็บ ให้หน้าเว็บเรียก backend ของตัวเอง แล้ว backend จึงเรียก API นี้

## รูปแบบผลลัพธ์

### 1. ค้นรายตัว (`GET /api/locations?sku=...` หรือ `?barcode=...`)

ตัวอย่างสมมติ (ตำแหน่งจริงเปลี่ยนได้):

```json
{
  "data": {
    "sku": "900157",
    "name": "ชื่อสินค้า",
    "location": "J11",
    "zone": "J",
    "shelf": 1,
    "level": 1,
    "updatedAt": "2026-11-09T00:00:00Z"
  }
}
```

### 2. ค้นหลาย SKU พร้อมกัน (`POST /api/locations`)

ส่ง JSON `{ "skus": ["700066", "700583"] }` (1–1,000 รายการ, ทุกตัวต้องเป็น string เพื่อรักษาเลข 0 นำหน้า) — API อ่านจาก `anin_loc.item_locations` ด้วย `GET` แบบแบ่งชุดอัตโนมัติ (อ่านอย่างเดียวเหมือน `GET`):

```json
{
  "data": {
    "locations": {
      "700066": {
        "sku": "700066",
        "location": "A31",
        "zone": "A",
        "shelf": 3,
        "level": 1,
        "updatedAt": "2026-11-09T00:00:00Z"
      },
      "700583": null
    }
  }
}
```

- `sku` และ `name` เป็น string; รหัสสินค้าไม่ถูกแปลงเป็นตัวเลข
- `location` เป็นตำแหน่งต้นฉบับ หรือ `null` ถ้ายังไม่มีตำแหน่ง (ในโหมด `POST` รายการที่ยังไม่มีตำแหน่งใน `item_locations` จะคืนค่าเป็น `null` ใต้คีย์ SKU นั้น ไม่คืน `404`)
- `zone` เป็น string/null, `shelf` และ `level` เป็น integer/null
  อ่านจากคอลัมน์ที่ฐานข้อมูลแยกไว้ ไม่แยกรหัสใหม่ซ้ำใน API
  `shelf` = เชลฟ์ (`aisle` ใน DB), `level` = ชั้นนับจากล่าง (`slot` ใน DB)
- รหัสพิเศษ เช่น `COOL`, `PRE`, `L1` คืนข้อความตามจริง โดยโซน/เชลฟ์/ชั้นเป็น `null`
- `updatedAt` เป็นเวลาที่แก้ตำแหน่งในฐานข้อมูล หรือ `null` ถ้าไม่มีรายการตำแหน่ง
  ไม่ใช่เวลาที่เรียก API
- ตำแหน่งผูกกับสินค้า ไม่ใช่หน่วย/บาร์โค้ด จึงคืนข้อมูลเดียวกันสำหรับทุกบาร์โค้ดของสินค้านั้น

ข้อผิดพลาดมีรูปแบบเดียวกันเสมอ:

```json
{
  "error": {
    "code": "NOT_FOUND",
    "message": "No product was found for this barcode or sku."
  }
}
```

| HTTP | code | ความหมาย/การแก้ไข |
|---|---|---|
| 200 | — | พบข้อมูล (โหมด `GET`: พบสินค้าแม้ยังไม่มีตำแหน่ง · โหมด `POST`: คืน map ครบทุก SKU ที่ขอ) |
| 400 | `INVALID_QUERY` | โหมด `GET` ส่ง barcode หรือ sku เพียงหนึ่งค่า; โหมด `POST` ห้ามส่ง query parameter |
| 400 | `INVALID_BODY` | โหมด `POST` ต้องส่ง JSON object `{ "skus": [...] }` เป็น string array 1–1,000 รายการ |
| 401 | `UNAUTHORIZED` | ตรวจ Bearer header และ key ของโปรเจ็กต์ |
| 404 | `NOT_FOUND` | ไม่พบสินค้าใน view (โหมด `GET`); ไม่ใช่ฐานข้อมูลล่ม |
| 405 | `METHOD_NOT_ALLOWED` | รองรับเฉพาะ `GET` และ `POST` |
| 413 | `PAYLOAD_TOO_LARGE` | ขนาด JSON body เกิน 128 KB |
| 503 | `API_NOT_CONFIGURED` | env ขาด/ไม่ถูกต้อง รวม JSON key ผิดหรือ key ซ้ำ |
| 503 | `UPSTREAM_UNAVAILABLE` | Supabase ปฏิเสธ/ขาดสิทธิ์/ตอบผิดรูปแบบ/ติดต่อไม่ได้/เกิน 8 วินาที |

API ไม่ cache ผลลัพธ์และไม่คืน error ภายในของฐานข้อมูลให้ผู้เรียก
ถ้า Supabase ไม่พร้อม ให้ผู้เรียก retry แบบเว้นช่วงและจำกัดจำนวนครั้ง
อย่าแสดง `503` เป็น “ไม่มีตำแหน่ง”

## เปลี่ยนหรือยกเลิกสิทธิ์

เพิ่มสมาชิกใหม่ใน JSON `LOCATION_API_KEYS` สำหรับระบบใหม่ แล้ว Redeploy
ถ้าจะเลิกให้ระบบหนึ่งใช้ ให้ลบสมาชิกของระบบนั้นและ Redeploy
หากต้องเปลี่ยน key โดยไม่สะดุด ให้เพิ่มชื่อชั่วคราวพร้อม key ใหม่ก่อน
เปลี่ยนฝั่งผู้เรียก แล้วจึงลบชื่อ/key เก่าและ Redeploy อีกครั้ง
Deployment เก่าที่มี URL แยกอาจยังมี env เดิม ต้องป้องกันหรือลบ deployment เก่าด้วยหาก key รั่ว

API จำกัดรูปแบบคำขอและเวลาเชื่อมต่อ แต่ยังไม่มี quota/rate limit แยกโปรเจ็กต์
ถ้าปริมาณเรียกสูง ให้ตั้งกฎ rate limit ใน Vercel Firewall ตามแผนที่ใช้อยู่

## ขอบเขตสิทธิ์ฐานข้อมูลและสถานะการทดสอบ

**Endpoint นี้อ่านอย่างเดียว** เพราะโค้ดส่งได้เฉพาะ `GET` ไปยัง `v_barcode_lookup` และ `item_locations` ใน `anin_loc` ที่กำหนดตายตัว (แม้ฝั่งผู้เรียกจะใช้ `POST` สำหรับ batch lookup ก็ไม่เคยส่งคำสั่งเขียนไป Supabase)
แต่ไม่ได้เปลี่ยน anon key ให้กลายเป็น credential อ่านอย่างเดียว:
RLS ของเว็บเดิมอนุญาต anon เขียนบางตารางใน `anin_loc` อยู่แล้ว
API key ป้องกัน endpoint ใหม่ ไม่ได้ปิดการเข้าถึง Supabase โดยตรงที่เว็บเดิมใช้อยู่
หากต้องการบังคับสิทธิ์อ่านอย่างเดียวถึงระดับฐานข้อมูล ต้องออกแบบ role/Auth และปรับสิทธิ์
แยกเป็นงานถัดไป พร้อมทดสอบเว็บ/PDA/Google Sheet เพื่อไม่ให้ระบบเดิมหยุดทำงาน

ใน cloud environment นี้ทดสอบได้ด้วย mock HTTP และ build เว็บ
การยืนยันข้อมูลจริงและ deployment บน Vercel ต้องทำหลังตั้งค่า env/network
และนำโค้ดขึ้น Vercel ตามขั้นตอนข้างต้น อย่าถือว่าการทดสอบ mock ผ่านคือยืนยัน production แล้ว
