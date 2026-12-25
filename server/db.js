const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');

const dataDir = path.join(__dirname, '..', 'data');
const dbPath = process.env.LABLINK_DB_PATH || path.join(dataDir, 'lablink.sqlite');
fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
db.exec(`
CREATE TABLE IF NOT EXISTS departments (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, code TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, department_id INTEGER NOT NULL REFERENCES departments(id), role TEXT NOT NULL DEFAULT 'student', study_year INTEGER NOT NULL DEFAULT 1 CHECK(study_year BETWEEN 1 AND 4));
CREATE TABLE IF NOT EXISTS equipment (id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, department_id INTEGER NOT NULL REFERENCES departments(id), location TEXT NOT NULL, description TEXT NOT NULL, specs TEXT NOT NULL DEFAULT '', total_units INTEGER NOT NULL DEFAULT 1 CHECK(total_units > 0), training_required INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'available', tags TEXT NOT NULL DEFAULT '[]', operational_status TEXT NOT NULL DEFAULT 'operational', condition_status TEXT NOT NULL DEFAULT 'available', restrictions TEXT NOT NULL DEFAULT '', max_hours INTEGER NOT NULL DEFAULT 8, equivalent_group TEXT NOT NULL DEFAULT '', technical_profile TEXT NOT NULL DEFAULT '{}', qr_code TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS projects (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL, description TEXT NOT NULL, deadline TEXT NOT NULL, requirements TEXT NOT NULL DEFAULT '[]');
CREATE TABLE IF NOT EXISTS bookings (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), project_id INTEGER NOT NULL REFERENCES projects(id), equipment_id INTEGER NOT NULL REFERENCES equipment(id), start_at TEXT NOT NULL, end_at TEXT NOT NULL, purpose TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', priority_score REAL NOT NULL DEFAULT 0, fairness_note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, reviewed_by INTEGER REFERENCES users(id), review_note TEXT NOT NULL DEFAULT '', waitlist_id INTEGER REFERENCES equipment_waitlist(id), CHECK(end_at > start_at));
CREATE TABLE IF NOT EXISTS training (user_id INTEGER NOT NULL REFERENCES users(id), equipment_id INTEGER NOT NULL REFERENCES equipment(id), completed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(user_id,equipment_id));
CREATE TABLE IF NOT EXISTS equipment_training_requirements (id INTEGER PRIMARY KEY, equipment_id INTEGER NOT NULL REFERENCES equipment(id) ON DELETE CASCADE, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', mandatory INTEGER NOT NULL DEFAULT 1 CHECK(mandatory IN (0,1)), requires_supervision INTEGER NOT NULL DEFAULT 0 CHECK(requires_supervision IN (0,1)), active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(equipment_id,name));
CREATE TABLE IF NOT EXISTS training_completions (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), requirement_id INTEGER NOT NULL REFERENCES equipment_training_requirements(id), completed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, verified_by INTEGER REFERENCES users(id), verification_note TEXT NOT NULL DEFAULT '', method TEXT NOT NULL DEFAULT 'staff_verified', UNIQUE(user_id,requirement_id));
CREATE INDEX IF NOT EXISTS training_completion_history ON training_completions(user_id,completed_at DESC);
CREATE TABLE IF NOT EXISTS access_history (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), equipment_id INTEGER NOT NULL REFERENCES equipment(id), booking_id INTEGER REFERENCES bookings(id), actor_id INTEGER REFERENCES users(id), action TEXT NOT NULL, details TEXT NOT NULL DEFAULT '{}', occurred_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS access_history_equipment ON access_history(equipment_id,occurred_at DESC);
CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY, actor_id INTEGER REFERENCES users(id), action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id INTEGER NOT NULL, details TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS usage_events (id INTEGER PRIMARY KEY, equipment_id INTEGER NOT NULL REFERENCES equipment(id), user_id INTEGER REFERENCES users(id), booking_id INTEGER REFERENCES bookings(id), scheduled_start TEXT, scheduled_end TEXT, actual_start TEXT, actual_end TEXT, source TEXT NOT NULL CHECK(source IN ('simulated','verified')), status TEXT NOT NULL DEFAULT 'complete', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS booking_usage_reviews (booking_id INTEGER PRIMARY KEY REFERENCES bookings(id), status TEXT NOT NULL CHECK(status IN ('candidate','verified_no_show')), detected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, verified_by INTEGER REFERENCES users(id), verified_at TEXT);
CREATE TABLE IF NOT EXISTS equipment_movements (id INTEGER PRIMARY KEY, equipment_id INTEGER NOT NULL REFERENCES equipment(id), user_id INTEGER NOT NULL REFERENCES users(id), booking_id INTEGER NOT NULL REFERENCES bookings(id), event_type TEXT NOT NULL CHECK(event_type IN ('collection','return')), qr_code TEXT NOT NULL, scan_method TEXT NOT NULL CHECK(scan_method IN ('camera','simulated','manual')), occurred_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, late_return INTEGER NOT NULL DEFAULT 0 CHECK(late_return IN (0,1)), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS equipment_movements_history ON equipment_movements(equipment_id,occurred_at DESC);
CREATE INDEX IF NOT EXISTS movements_user_history ON equipment_movements(user_id,occurred_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS equipment_booking_single_collection ON equipment_movements(booking_id) WHERE event_type='collection';
CREATE UNIQUE INDEX IF NOT EXISTS equipment_booking_single_return ON equipment_movements(booking_id) WHERE event_type='return';
CREATE TABLE IF NOT EXISTS maintenance_logs (id INTEGER PRIMARY KEY, equipment_id INTEGER NOT NULL REFERENCES equipment(id), actor_id INTEGER REFERENCES users(id), note TEXT NOT NULL, downtime_start TEXT NOT NULL, downtime_end TEXT, source TEXT NOT NULL DEFAULT 'verified', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS equipment_condition_reports (id INTEGER PRIMARY KEY, equipment_id INTEGER NOT NULL REFERENCES equipment(id), reporter_id INTEGER NOT NULL REFERENCES users(id), report_type TEXT NOT NULL CHECK(report_type IN ('fault','damage')), description TEXT NOT NULL, photo_data TEXT, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','cleared')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, cleared_by INTEGER REFERENCES users(id), cleared_at TEXT);
CREATE TABLE IF NOT EXISTS equipment_waitlist (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), project_id INTEGER NOT NULL REFERENCES projects(id), equipment_id INTEGER NOT NULL REFERENCES equipment(id), preferred_start TEXT NOT NULL, preferred_end TEXT NOT NULL, purpose TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'waiting', priority_score REAL NOT NULL DEFAULT 0, fairness_note TEXT NOT NULL DEFAULT '', offered_start TEXT, offered_end TEXT, offer_expires_at TEXT, booking_id INTEGER REFERENCES bookings(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS waitlist_equip_slot_status ON equipment_waitlist(equipment_id,status,preferred_start,preferred_end,priority_score);
CREATE UNIQUE INDEX IF NOT EXISTS waitlist_no_duplicate_active_entry ON equipment_waitlist(user_id,equipment_id,preferred_start,preferred_end) WHERE status IN ('waiting','offered','accepted_pending_approval');
CREATE TABLE IF NOT EXISTS notifications (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), event_type TEXT NOT NULL, title TEXT NOT NULL, message TEXT NOT NULL, entity_type TEXT NOT NULL DEFAULT 'system', entity_id INTEGER, read_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(user_id,event_type,entity_type,entity_id,created_at));
CREATE INDEX IF NOT EXISTS bookings_equipment_slot ON bookings(equipment_id,start_at,end_at,status);
CREATE UNIQUE INDEX IF NOT EXISTS bookings_user_exact_slot ON bookings(user_id,equipment_id,start_at,end_at) WHERE status IN ('pending','approved');
CREATE INDEX IF NOT EXISTS bookings_user_date ON bookings(user_id,created_at);
`);
if(!db.prepare('PRAGMA table_info(users)').all().some(c=>c.name==='study_year'))db.exec('ALTER TABLE users ADD COLUMN study_year INTEGER NOT NULL DEFAULT 1 CHECK(study_year BETWEEN 1 AND 4)');
for(const [column,definition] of [['email','TEXT'],['password_hash','TEXT'],['is_demo','INTEGER NOT NULL DEFAULT 0']]){
  if(!db.prepare('PRAGMA table_info(users)').all().some(c=>c.name===column))db.exec(`ALTER TABLE users ADD COLUMN ${column} ${definition}`);
}
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique ON users(email) WHERE email IS NOT NULL;
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK(kind IN ('demo','password')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, expires_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id,expires_at);`);
db.prepare("DELETE FROM sessions WHERE expires_at<=?").run(new Date().toISOString());
// One active offer per slot is wrong for multi-unit equipment; capacity is
// enforced transactionally via held-offer counts in promoteWaitlist/accept.
db.exec('DROP INDEX IF EXISTS waitlist_one_active_offer_per_slot');
for(const [column,definition] of [['operational_status',"TEXT NOT NULL DEFAULT 'operational'"],['condition_status',"TEXT NOT NULL DEFAULT 'available'"],['restrictions',"TEXT NOT NULL DEFAULT ''"],['max_hours','INTEGER NOT NULL DEFAULT 8'],['equivalent_group',"TEXT NOT NULL DEFAULT ''"],['technical_profile',"TEXT NOT NULL DEFAULT '{}' "]]){
  if(!db.prepare('PRAGMA table_info(equipment)').all().some(c=>c.name===column)) db.exec(`ALTER TABLE equipment ADD COLUMN ${column} ${definition}`);
}
db.exec("UPDATE equipment SET condition_status=CASE WHEN operational_status='operational' THEN 'available' ELSE 'under_maintenance' END WHERE condition_status='available' AND operational_status<>'operational'");
if(!db.prepare('PRAGMA table_info(equipment)').all().some(c=>c.name==='qr_code'))db.exec("ALTER TABLE equipment ADD COLUMN qr_code TEXT NOT NULL DEFAULT ''");
db.prepare("UPDATE equipment SET qr_code='LABLINK-EQ-'||printf('%06d',id) WHERE qr_code='' OR qr_code IS NULL").run();
if(!db.prepare('PRAGMA table_info(bookings)').all().some(c=>c.name==='waitlist_id'))db.exec('ALTER TABLE bookings ADD COLUMN waitlist_id INTEGER REFERENCES equipment_waitlist(id)');
db.exec(`CREATE TRIGGER IF NOT EXISTS equipment_mark_in_use AFTER INSERT ON usage_events WHEN NEW.source='verified' AND NEW.status='in_progress' BEGIN UPDATE equipment SET condition_status='in_use' WHERE id=NEW.equipment_id AND operational_status='operational' AND condition_status='available'; END;
CREATE TRIGGER IF NOT EXISTS equipment_restore_available AFTER UPDATE OF status ON usage_events WHEN OLD.status='in_progress' AND NEW.status='complete' AND NOT EXISTS(SELECT 1 FROM usage_events WHERE equipment_id=NEW.equipment_id AND source='verified' AND status='in_progress') BEGIN UPDATE equipment SET condition_status='available' WHERE id=NEW.equipment_id AND operational_status='operational' AND condition_status='in_use'; END;`);
for(const [column,definition] of [['estimated_hours','REAL'],['proposed_hours','REAL'],['duration_change_note',"TEXT NOT NULL DEFAULT ''"],['duration_change_by','INTEGER REFERENCES users(id)']]){
  if(!db.prepare('PRAGMA table_info(bookings)').all().some(c=>c.name===column))db.exec(`ALTER TABLE bookings ADD COLUMN ${column} ${definition}`);
}

function seed() {
  if (db.prepare('SELECT count(*) n FROM equipment').get().n) return;
  const departments = [['Electronics & Communication','ECE'],['Computer Science','CSE'],['Mechanical Engineering','ME'],['Physics','PHY'],['Design & Innovation','DES']];
  const dep = db.prepare('INSERT INTO departments(name,code) VALUES (?,?)'); departments.forEach(x => dep.run(...x));
  const d = Object.fromEntries(db.prepare('SELECT id,name FROM departments').all().map(x => [x.name,x.id]));
  const user = db.prepare('INSERT INTO users(name,department_id,role,study_year) VALUES (?,?,?,?)');
  [['Aarav Sharma',d['Electronics & Communication'],'student',3],['Priya Nair',d['Computer Science'],'student',4],['Kabir Mehta',d['Mechanical Engineering'],'student',1],['Ananya Iyer',d['Physics'],'student',2],['Dr. Meera Rao',d['Electronics & Communication'],'faculty',1],['Dr. Rohan Das',d['Computer Science'],'faculty',1],['LabLink Admin',d['Design & Innovation'],'admin',1]].forEach(x=>user.run(...x));
  const equip = db.prepare('INSERT INTO equipment(name,category,department_id,location,description,specs,total_units,training_required,status,tags) VALUES (?,?,?,?,?,?,?,?,?,?)');
  [
    ['ESP32 Development Kit','Development boards',d['Electronics & Communication'],'ECE Lab · Room 204','Wi-Fi and Bluetooth enabled microcontroller board for connected prototypes.','Dual-core 240 MHz · Wi-Fi · Bluetooth · 30 GPIO',12,0,'available',['iot','embedded','microcontroller','wireless']],
    ['Oscilloscope · 100 MHz','Test & measurement',d['Electronics & Communication'],'ECE Lab · Room 210','Four-channel digital oscilloscope for signal analysis and circuit debugging.','4 channels · 100 MHz · 1 GS/s',3,1,'available',['electronics','signals','circuit','measurement']],
    ['Arduino Uno R4','Development boards',d['Electronics & Communication'],'Open Hardware Bench · Room 204','Rapid prototyping microcontroller board with USB-C and LED matrix.','48 MHz · USB-C · 14 digital I/O',10,0,'available',['iot','embedded','microcontroller']],
    ['Jetson Nano Developer Kit','AI & compute',d['Computer Science'],'AI Lab · Room 318','Edge AI development kit for computer vision and robotics projects.','128-core GPU · 4 GB RAM · 4 USB ports',4,1,'available',['ai','computer vision','robotics','edge']],
    ['GPU Workstation','AI & compute',d['Computer Science'],'AI Lab · Room 320','High-performance workstation for model training and rendering.','RTX 4070 · 32 GB RAM · Linux',2,0,'available',['ai','machine learning','compute','gpu']],
    ['3D Printer · Prusa MK4','Fabrication',d['Mechanical Engineering'],'Maker Lab · Ground floor','Reliable FDM printer for functional prototypes and enclosures.','250 × 210 × 220 mm · PLA/PETG/ABS',2,1,'available',['3d print','prototype','fabrication','design']],
    ['CNC Router','Fabrication',d['Mechanical Engineering'],'Workshop · Bay 3','Three-axis CNC router for milling sheet materials and soft metals.','600 × 400 mm · 3-axis',1,1,'available',['fabrication','cnc','manufacturing']],
    ['Thermal Camera','Sensors & imaging',d['Physics'],'Applied Physics Lab · Room 115','Infrared imaging camera for thermal studies and diagnostics.','-20°C to 650°C · 320 × 240',2,1,'available',['thermal','imaging','sensor']],
    ['Soldering Station','Electronics & tools',d['Electronics & Communication'],'ECE Lab · Room 204','Temperature-controlled soldering iron and safe fume extraction.','200–480°C · lead-free ready',5,0,'available',['electronics','soldering','prototype']],
    ['Laser Cutter','Fabrication',d['Design & Innovation'],'Design Studio · Room 012','CO₂ laser for precision cutting and engraving of workshop materials.','600 × 400 mm · 60 W',1,1,'available',['fabrication','laser','design','prototype']]
  ].forEach(x=>equip.run(x[0],x[1],x[2],x[3],x[4],x[5],x[6],x[7],x[8],JSON.stringify(x[9])));
  const project=db.prepare('INSERT INTO projects(user_id,name,description,deadline,requirements) VALUES (?,?,?,?,?)');
  const today=new Date(); const date=n=>{const v=new Date(today);v.setDate(v.getDate()+n);return v.toISOString().slice(0,10)};
  project.run(1,'Smart greenhouse monitor','An IoT greenhouse system measuring temperature and humidity with wireless data logging.',date(12),'["iot","sensor","microcontroller"]');
  project.run(2,'Edge vision rover','A small rover that detects and classifies objects locally using a camera.',date(19),'["robotics","computer vision","edge"]');
  project.run(3,'Rapid prototype enclosure','Design and fabricate a durable enclosure for a wearable device.',date(9),'["3d print","prototype","design"]');
  project.run(4,'Thermal materials study','Compare heat dissipation across material samples with infrared imaging.',date(25),'["thermal","imaging","sensor"]');
  db.prepare('INSERT INTO training(user_id,equipment_id) VALUES (1,2),(2,4),(3,6),(3,7),(4,8),(1,10)').run();
}
db.exec('BEGIN IMMEDIATE');try{seed();db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}
db.prepare("UPDATE users SET study_year=CASE name WHEN 'Aarav Sharma' THEN 3 WHEN 'Priya Nair' THEN 4 WHEN 'Kabir Mehta' THEN 1 WHEN 'Ananya Iyer' THEN 2 ELSE study_year END WHERE role='student' AND name IN ('Aarav Sharma','Priya Nair','Kabir Mehta','Ananya Iyer')").run();
db.prepare("UPDATE equipment SET qr_code='LABLINK-EQ-'||printf('%06d',id) WHERE qr_code='' OR qr_code IS NULL").run();
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS equipment_qr_code_unique ON equipment(qr_code)');
// Keep legacy training_required equipment usable while giving each item an explicit, auditable certification.
const ensureSafetyRequirement=db.prepare('INSERT OR IGNORE INTO equipment_training_requirements(equipment_id,name,description,mandatory,requires_supervision) VALUES(?,?,?,?,?)');
for(const item of db.prepare('SELECT id,name FROM equipment WHERE training_required=1').all()){
  const supervised=/\b(cnc|laser cutter)\b/i.test(item.name);
  ensureSafetyRequirement.run(item.id,`${item.name} safety certification`,`Required safety and operating procedure for ${item.name}.`,1,supervised?1:0);
}
// One-time compatibility migration from the prototype's per-equipment training flag.
const legacyCompletions=db.prepare('INSERT OR IGNORE INTO training_completions(user_id,requirement_id,completed_at,method) SELECT t.user_id,r.id,t.completed_at,\'legacy_record\' FROM training t JOIN equipment_training_requirements r ON r.equipment_id=t.equipment_id WHERE r.active=1 AND r.mandatory=1');
legacyCompletions.run();
const equipmentProfiles=[['ESP32 Development Kit',['microcontroller','embedded','iot','wireless','bluetooth','gpio'],{clock_mhz:240,gpio:30}],['Oscilloscope · 100 MHz',['oscilloscope','signal_measurement','circuit_debug','electronics'],{bandwidth_mhz:100,channels:4,sample_rate_gsps:1}],['Arduino Uno R4',['microcontroller','embedded','iot','gpio'],{clock_mhz:48,gpio:14}],['Jetson Nano Developer Kit',['edge_ai','computer_vision','robotics','gpu_compute'],{ram_gb:4,gpu_cores:128}],['GPU Workstation',['gpu_compute','machine_learning','ai_training','computer_vision'],{ram_gb:32}],['3D Printer · Prusa MK4',['3d_printing','additive_manufacturing','prototyping','enclosure'],{build_x_mm:250,build_y_mm:210,build_z_mm:220}],['CNC Router',['cnc_milling','fabrication','manufacturing'],{work_x_mm:600,work_y_mm:400,axes:3}],['Thermal Camera',['thermal_imaging','temperature_measurement','sensor'],{resolution_x:320,resolution_y:240,temp_max_c:650}],['Soldering Station',['soldering','pcb_rework','electronics'],{temp_min_c:200,temp_max_c:480}],['Laser Cutter',['laser_cutting','fabrication','prototyping'],{work_x_mm:600,work_y_mm:400,power_w:60}]];
const saveProfile=db.prepare("UPDATE equipment SET technical_profile=? WHERE name=? AND (technical_profile IS NULL OR technical_profile='' OR technical_profile='{}')");for(const [name,capabilities,specifications] of equipmentProfiles)saveProfile.run(JSON.stringify({capabilities,specifications}),name);
db.exec(`DROP TRIGGER IF EXISTS notify_booking_created; DROP TRIGGER IF EXISTS notify_booking_status; DROP TRIGGER IF EXISTS notify_equipment_updated; DROP TRIGGER IF EXISTS notify_training_verified;
CREATE TRIGGER notify_booking_created AFTER INSERT ON bookings BEGIN INSERT OR IGNORE INTO notifications(user_id,event_type,title,message,entity_type,entity_id) VALUES(NEW.user_id,'booking_submitted','Request submitted','Your equipment request is pending approval.','booking',NEW.id); INSERT OR IGNORE INTO notifications(user_id,event_type,title,message,entity_type,entity_id) SELECT id,'booking_pending','New request to review','A student submitted an equipment request.','booking',NEW.id FROM users WHERE role IN ('faculty','hod','admin'); END;
CREATE TRIGGER notify_booking_status AFTER UPDATE OF status ON bookings WHEN OLD.status<>NEW.status BEGIN INSERT OR IGNORE INTO notifications(user_id,event_type,title,message,entity_type,entity_id) VALUES(NEW.user_id,'booking_'||NEW.status,'Request '||NEW.status,'Your booking request status changed to '||NEW.status||'. '||coalesce(NEW.review_note,''),'booking',NEW.id); END;
CREATE TRIGGER notify_equipment_updated AFTER UPDATE OF operational_status,restrictions,total_units,training_required ON equipment BEGIN INSERT OR IGNORE INTO notifications(user_id,event_type,title,message,entity_type,entity_id) SELECT id,'equipment_updated','Equipment availability changed',NEW.name||' status or access requirements were updated.','equipment',NEW.id FROM users WHERE role IN ('student','project_team'); END;
CREATE TRIGGER notify_training_verified AFTER INSERT ON training BEGIN INSERT OR IGNORE INTO notifications(user_id,event_type,title,message,entity_type,entity_id) VALUES(NEW.user_id,'training_verified','Training verified','Your equipment safety training has been verified.','equipment',NEW.equipment_id); END;`);
// Add demo personas to databases created by earlier prototype versions.
const demoDepartment=db.prepare('SELECT id FROM departments WHERE code=?');
for(const [name,code,role] of [['Project Team Atlas','CSE','project_team'],['Lab Technician','ECE','technician'],['Head of Department','DES','hod']]){
  if(!db.prepare('SELECT 1 FROM users WHERE role=?').get(role)) db.prepare('INSERT INTO users(name,department_id,role) VALUES(?,?,?)').run(name,demoDepartment.get(code).id,role);
}
if(db.prepare('SELECT count(*) n FROM usage_events').get().n===0){const seedUsage=db.prepare("INSERT INTO usage_events(equipment_id,scheduled_start,scheduled_end,actual_start,actual_end,source,status) VALUES(?,?,?,NULL,NULL,'simulated','complete')");const counts=[8,5,7,10,14,4,2,3,9,2];for(const e of db.prepare('SELECT id FROM equipment ORDER BY id').all()){for(let i=0;i<(counts[e.id-1]||2);i++){const end=new Date();end.setDate(end.getDate()-((i*3+e.id)%28)-1);end.setHours(15,0,0,0);const start=new Date(end);start.setHours(start.getHours()-1-(i%3));seedUsage.run(e.id,start.toISOString(),end.toISOString());}}}
// Seed/demo accounts: clearly labelled demo personas that ALSO have real
// password login. Password comes from LABLINK_DEMO_PASSWORD or a documented
// demo default; only set when no hash exists yet, so changing the env var
// later does not silently rotate credentials on an existing database.
const {hashPassword}=require('./security');
const DEMO_PASSWORD=process.env.LABLINK_DEMO_PASSWORD||'LabLinkDemo2026!';
const DEMO_ACCOUNTS={'Aarav Sharma':'aarav@demo.lablink.local','Priya Nair':'priya@demo.lablink.local','Kabir Mehta':'kabir@demo.lablink.local','Ananya Iyer':'ananya@demo.lablink.local','Dr. Meera Rao':'meera@demo.lablink.local','Dr. Rohan Das':'rohan@demo.lablink.local','LabLink Admin':'admin@demo.lablink.local','Project Team Atlas':'team@demo.lablink.local','Lab Technician':'technician@demo.lablink.local','Head of Department':'hod@demo.lablink.local'};
for(const [name,email] of Object.entries(DEMO_ACCOUNTS)){
  const row=db.prepare('SELECT id,password_hash FROM users WHERE name=? ORDER BY id LIMIT 1').get(name);
  if(row)db.prepare('UPDATE users SET is_demo=1,email=COALESCE(email,?),password_hash=COALESCE(password_hash,?) WHERE id=?').run(email,row.password_hash?null:hashPassword(DEMO_PASSWORD),row.id);
}
module.exports={db,DEMO_ACCOUNTS};
