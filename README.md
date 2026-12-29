# KiCad-to-GCode Studio (K2G + bCNC Edition)

🚀 **شغّل البرنامج مباشرة من GitHub بدون أي تثبيت:**  
👉 **https://mosa0114.github.io/kicad-to-gcode-studio/**

برنامج مفتوح المصدر يحوّل ملفات **KiCad (`.kicad_pcb`)** مباشرة إلى ملفات **G-Code** جاهزة لماكينات **GRBL 1.1 / Candle**، ويجمع بين خبرتنا العملية في حفر الـ PCB على CNC 3018 وبين أقوى أفكار **bCNC**.

---

## طرق التشغيل

### 1. التشغيل المباشر من GitHub Pages (بدون تثبيت!)
افتح الرابط مباشرة في **Chrome أو Edge**:
> **https://mosa0114.github.io/kicad-to-gcode-studio/**

يعمل بالكامل داخل المتصفح (100% Client-Side):
- اسحب وأفلت أي ملف `.kicad_pcb` (أو اضغط **تجربة فورية بمثال جاهز**).
- يعالج ملفات KiCad 8/9/10/11 مباشرة مع محرك عزل نحاس هندسي (Boolean Polygon Union).
- يولّد حزمة `GCODE_READY.zip` كاملة (البراغي، الوجهين، DeepCut، الثقوب مقسمة بالحجم والمرحلة + `Stage_00`، إطار القص مع Tabs).
- يتصل مباشرة بماكينة الـ CNC عبر USB من المتصفح باستخدام **Web Serial API** + دعم **الجوستك (Gamepad/Joystick)**!

### 2. التشغيل المحلي الكامل على Windows (مع `kicad-cli` + `pcb2gcode` Voronoi + ريموت الموبايل `/pendant`)
```powershell
git clone https://github.com/mosa0114/kicad-to-gcode-studio.git
cd kicad-to-gcode-studio
.\launch.ps1
```
- الواجهة الرئيسية: `http://127.0.0.1:8765`
- ريموت الموبايل عبر الواي فاي المحلي (bCNC Pendant): `http://<PC-IP>:8765/pendant`

### 3. التشغيل السحابي عبر GitHub Codespaces
من صفحة المستودع اضغط **Code → Codespaces → Create codespace on main**.

---

## أبرز المزايا المدمجة (K2G + bCNC)
1. **قراءة مباشرة لـ `.kicad_pcb`** بدون لمس الملف الأصلي وحفظ الإعدادات في `project.k2g.json`.
2. **ترقية تلقائية للـ CNC:** تكبير حلقات البادات (Annular Rings)، توسيع المسارات، وتعديل مناطق النحاس (`Full Connection`).
3. **توسيط تلقائي بين برغيي التثبيت والقلب (Double-Sided):** إعداد جاهز لماكينة CNC 3018 (`300×180mm`، نقطة الصفر أسفل-يمين `-X, +Y`، محور القلب `X=-150`، خط المنتصف `Y=90`) + أزرار إزاحة فورية `ΔX / ΔY`.
4. **تكرار اللوحات (`Rows × Cols` Panelization):** مع شقوق الفصل الداخلية وجسور التثبيت القابلة للتعديل على الرسم (`Tabs`).
5. **أفكار bCNC المدمجة:**
   - **Block Editor & TSP Optimizer:** تفعيل/تعطيل أي مسار بالرسم، ترتيب المسارات بأقصر مسافة، تصدير **إصلاح مسار واحد (`-0.08mm`)**، أو **استئناف الحفر من أي بلوك (`Resume`)**.
   - **2-Point Orient:** تعويض الميلان الزاوي والانحراف بعد قلب اللوح أفقياً.
   - **Autoleveling (Z-Probe Grid + Bilinear Heightmap + `.probe`)** لتعويض ميلان ألواح الـ FR4.
   - **WCS (`G54`–`G59`) + Macros + Gamepad/Joystick + Web Serial USB + Mobile Pendant.**
6. **فحص أمان ما قبل التشغيل (Pre-Flight):** حماية مسارات المحيط مثل `+3.3V`، فحص حدود الماكينة، مسافة الأمان عن البراغي، وتطابق الثقوب.
