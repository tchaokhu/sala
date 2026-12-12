import type { Metadata } from 'next'

// The privacy policy for The Cozy Keys' Meta app (the one that posts rooms to
// the Page through fb-post, ADR 0018). Meta will not switch an app to Live
// without a public Privacy Policy URL, and a Live app is what makes its Page
// posts visible to everyone rather than only to people with a role on the app.
// The page is static and public: lib/supabase-middleware.ts lists /privacy as
// a path a signed-out visitor may reach.
export const metadata: Metadata = {
  title: 'Privacy policy · The Cozy Keys',
  description: 'How The Cozy Keys app handles data on Facebook',
}

export default function PrivacyPage() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 p-6 leading-relaxed">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold">นโยบายความเป็นส่วนตัว</h1>
        <p className="text-muted">Privacy policy · The Cozy Keys · ปรับปรุงล่าสุด 12 ธันวาคม 2026</p>
      </header>

      <section className="flex flex-col gap-3" lang="th">
        <p>
          แอป TheCozyKeys บน Facebook เป็นของ The Cozy Keys ผู้ให้บริการหาห้องเช่าในศรีราชาและแหลมฉบัง
          แอปนี้ใช้เพื่อโพสต์ประกาศห้องให้เช่าและตอบคอมเมนต์บนเพจ The Cozy Keys ของเราเองเท่านั้น
        </p>
        <h2 className="text-lg font-semibold">ข้อมูลที่แอปใช้</h2>
        <ul className="list-disc pl-6">
          <li>รายชื่อเพจที่ผู้ดูแลเพจของเราจัดการ เพื่อเลือกเพจ The Cozy Keys</li>
          <li>โพสต์ รูป และคอมเมนต์ที่แอปสร้างบนเพจ The Cozy Keys และลิงก์ของโพสต์นั้น</li>
        </ul>
        <p>
          แอปไม่เก็บข้อมูลส่วนตัวของผู้ใช้ Facebook คนอื่น ไม่ขายหรือส่งต่อข้อมูลให้ใคร
          และไม่ใช้ข้อมูลเพื่อโฆษณา ข้อมูลห้องเช่าเก็บในระบบหลังบ้านของเราซึ่งเข้าได้เฉพาะทีมงาน
        </p>
        <h2 className="text-lg font-semibold">การขอลบข้อมูล</h2>
        <p>
          หากต้องการให้ลบข้อมูลที่เกี่ยวกับคุณ ติดต่อเราทาง LINE @thecozykeys หรือโทร 087 670 6436
          เราจะลบให้ภายใน 30 วัน
        </p>
      </section>

      <section className="flex flex-col gap-3 border-t border-border pt-6" lang="en">
        <p>
          The TheCozyKeys app on Facebook belongs to The Cozy Keys, a room-rental agency in
          Sriracha and Laem Chabang. It is used only to publish room listings and reply to comments
          on our own Facebook Page, The Cozy Keys.
        </p>
        <h2 className="text-lg font-semibold">Data the app uses</h2>
        <ul className="list-disc pl-6">
          <li>The list of Pages our Page admin manages, to select The Cozy Keys Page.</li>
          <li>The posts, photos and comments the app creates on that Page, and each post&apos;s link.</li>
        </ul>
        <p>
          The app does not collect personal data about other Facebook users, does not sell or share
          data with anyone, and does not use data for advertising. Room listings are kept in our
          back-office system, which only our team can access.
        </p>
        <h2 className="text-lg font-semibold">Data deletion</h2>
        <p>
          To have data about you deleted, contact us on LINE at @thecozykeys or by phone at
          +66 87 670 6436. We delete it within 30 days.
        </p>
      </section>
    </main>
  )
}
