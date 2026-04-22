import { pool } from "@workspace/db";

const MEDICAL_DEPARTMENTS = [
  { name: "General Medicine", description: "Internal medicine and general healthcare" },
  { name: "Cardiology", description: "Heart and cardiovascular system" },
  { name: "Orthopedics", description: "Musculoskeletal system, bones, joints, ligaments" },
  { name: "Pediatrics", description: "Medical care of infants, children, and adolescents" },
  { name: "Neurology", description: "Nervous system disorders" },
  { name: "General Surgery", description: "Surgical procedures across the body" },
  { name: "Obstetrics & Gynecology", description: "Women's health, pregnancy, childbirth" },
  { name: "Dermatology", description: "Skin, hair, and nail disorders" },
  { name: "Ophthalmology", description: "Eye and vision care" },
  { name: "ENT", description: "Ear, nose, and throat disorders" },
  { name: "Pulmonology", description: "Respiratory system and lung diseases" },
  { name: "Gastroenterology", description: "Digestive system and gastrointestinal tract" },
  { name: "Nephrology", description: "Kidney diseases and renal care" },
  { name: "Urology", description: "Urinary tract and male reproductive system" },
  { name: "Endocrinology", description: "Hormonal and metabolic disorders" },
  { name: "Oncology", description: "Cancer diagnosis and treatment" },
  { name: "Psychiatry", description: "Mental health and behavioral disorders" },
  { name: "Rheumatology", description: "Autoimmune and musculoskeletal diseases" },
  { name: "Plastic Surgery", description: "Reconstructive and cosmetic surgery" },
  { name: "Anesthesiology", description: "Anesthesia and perioperative medicine" },
  { name: "Dental", description: "Oral health, teeth, and gums" },
  { name: "Neonatology", description: "Newborn infant care, especially premature" },
  { name: "Cardiothoracic Surgery", description: "Surgery of heart, lungs, and chest" },
  { name: "Neurosurgery", description: "Surgical treatment of nervous system disorders" },
  { name: "Vascular Surgery", description: "Surgery of blood vessels" },
  { name: "Pain Management", description: "Chronic pain evaluation and treatment" },
  { name: "Physical Medicine & Rehabilitation", description: "Functional restoration and disability management" },
  { name: "Infectious Diseases", description: "Diagnosis and treatment of infectious conditions" },
  { name: "Hematology", description: "Blood disorders and blood-forming organs" },
  { name: "Interventional Radiology", description: "Image-guided minimally invasive procedures" },
];

interface DoctorSeed {
  firstName: string;
  lastName: string;
  specialization: string;
  department: string;
  phone: string;
  email: string;
  licenseNumber: string;
  schedules: Array<{
    days: number[];
    slotStart: string;
    slotEnd: string;
    slotDuration: number;
    maxPatients: number;
    room: string;
    fees: number;
  }>;
}

const DOCTORS: DoctorSeed[] = [
  // General Medicine (4 doctors)
  { firstName: "Rajesh", lastName: "Sharma", specialization: "General Physician", department: "General Medicine", phone: "9876543101", email: "rajesh.sharma@hospital.in", licenseNumber: "AP/MC/2008/12345",
    schedules: [{ days: [1,2,3,4,5,6], slotStart: "09:00", slotEnd: "13:00", slotDuration: 15, maxPatients: 4, room: "OPD-101", fees: 500 }] },
  { firstName: "Meena", lastName: "Kumari", specialization: "Internal Medicine", department: "General Medicine", phone: "9876543102", email: "meena.kumari@hospital.in", licenseNumber: "AP/MC/2010/12346",
    schedules: [{ days: [1,2,3,4,5], slotStart: "14:00", slotEnd: "18:00", slotDuration: 15, maxPatients: 4, room: "OPD-102", fees: 500 }] },
  { firstName: "Suresh", lastName: "Babu", specialization: "Family Medicine", department: "General Medicine", phone: "9876543103", email: "suresh.babu@hospital.in", licenseNumber: "AP/MC/2012/12347",
    schedules: [{ days: [1,3,5], slotStart: "09:00", slotEnd: "13:00", slotDuration: 15, maxPatients: 4, room: "OPD-103", fees: 400 }] },
  { firstName: "Lakshmi", lastName: "Devi", specialization: "Diabetology & General Medicine", department: "General Medicine", phone: "9876543104", email: "lakshmi.devi@hospital.in", licenseNumber: "AP/MC/2015/12348",
    schedules: [{ days: [2,4,6], slotStart: "10:00", slotEnd: "14:00", slotDuration: 20, maxPatients: 3, room: "OPD-104", fees: 600 }] },

  // Cardiology (3 doctors)
  { firstName: "Priya", lastName: "Patel", specialization: "Interventional Cardiologist", department: "Cardiology", phone: "9876543201", email: "priya.patel@hospital.in", licenseNumber: "AP/MC/2006/22345",
    schedules: [{ days: [1,2,3,4,5,6], slotStart: "09:00", slotEnd: "13:00", slotDuration: 20, maxPatients: 3, room: "OPD-201", fees: 800 }] },
  { firstName: "Venkat", lastName: "Rao", specialization: "Clinical Cardiologist", department: "Cardiology", phone: "9876543202", email: "venkat.rao@hospital.in", licenseNumber: "AP/MC/2009/22346",
    schedules: [{ days: [1,2,3,4,5], slotStart: "14:00", slotEnd: "18:00", slotDuration: 20, maxPatients: 3, room: "OPD-202", fees: 800 }] },
  { firstName: "Anand", lastName: "Murthy", specialization: "Electrophysiologist", department: "Cardiology", phone: "9876543203", email: "anand.murthy@hospital.in", licenseNumber: "AP/MC/2011/22347",
    schedules: [{ days: [1,3,5], slotStart: "10:00", slotEnd: "14:00", slotDuration: 20, maxPatients: 3, room: "OPD-203", fees: 1000 }] },

  // Orthopedics (3 doctors)
  { firstName: "Arun", lastName: "Kumar", specialization: "Orthopedic Surgeon", department: "Orthopedics", phone: "9876543301", email: "arun.kumar@hospital.in", licenseNumber: "AP/MC/2007/32345",
    schedules: [{ days: [1,2,3,4,5,6], slotStart: "09:00", slotEnd: "13:00", slotDuration: 20, maxPatients: 3, room: "OPD-301", fees: 700 }] },
  { firstName: "Srinivas", lastName: "Reddy", specialization: "Joint Replacement Surgeon", department: "Orthopedics", phone: "9876543302", email: "srinivas.reddy@hospital.in", licenseNumber: "AP/MC/2010/32346",
    schedules: [{ days: [1,2,3,4,5], slotStart: "14:00", slotEnd: "17:00", slotDuration: 20, maxPatients: 3, room: "OPD-302", fees: 800 }] },
  { firstName: "Kavitha", lastName: "Nair", specialization: "Spine Surgeon", department: "Orthopedics", phone: "9876543303", email: "kavitha.nair@hospital.in", licenseNumber: "AP/MC/2013/32347",
    schedules: [{ days: [2,4,6], slotStart: "09:00", slotEnd: "13:00", slotDuration: 20, maxPatients: 3, room: "OPD-303", fees: 900 }] },

  // Pediatrics (3 doctors)
  { firstName: "Sunitha", lastName: "Reddy", specialization: "Pediatrician", department: "Pediatrics", phone: "9876543401", email: "sunitha.reddy@hospital.in", licenseNumber: "AP/MC/2009/42345",
    schedules: [{ days: [1,2,3,4,5,6], slotStart: "09:00", slotEnd: "13:00", slotDuration: 15, maxPatients: 4, room: "OPD-401", fees: 500 }] },
  { firstName: "Ramesh", lastName: "Gupta", specialization: "Pediatric Pulmonologist", department: "Pediatrics", phone: "9876543402", email: "ramesh.gupta@hospital.in", licenseNumber: "AP/MC/2012/42346",
    schedules: [{ days: [1,3,5], slotStart: "14:00", slotEnd: "17:00", slotDuration: 15, maxPatients: 4, room: "OPD-402", fees: 600 }] },
  { firstName: "Divya", lastName: "Shankar", specialization: "Pediatric Gastroenterologist", department: "Pediatrics", phone: "9876543403", email: "divya.shankar@hospital.in", licenseNumber: "AP/MC/2014/42347",
    schedules: [{ days: [2,4,6], slotStart: "10:00", slotEnd: "14:00", slotDuration: 15, maxPatients: 4, room: "OPD-403", fees: 600 }] },

  // Neurology (2 doctors)
  { firstName: "Prasad", lastName: "Rao", specialization: "Neurologist", department: "Neurology", phone: "9876543501", email: "prasad.rao@hospital.in", licenseNumber: "AP/MC/2008/52345",
    schedules: [{ days: [1,2,3,4,5], slotStart: "09:00", slotEnd: "13:00", slotDuration: 20, maxPatients: 3, room: "OPD-501", fees: 800 }] },
  { firstName: "Deepa", lastName: "Menon", specialization: "Epileptologist", department: "Neurology", phone: "9876543502", email: "deepa.menon@hospital.in", licenseNumber: "AP/MC/2011/52346",
    schedules: [{ days: [1,3,5], slotStart: "14:00", slotEnd: "17:00", slotDuration: 20, maxPatients: 3, room: "OPD-502", fees: 900 }] },

  // General Surgery (3 doctors)
  { firstName: "Mahesh", lastName: "Varma", specialization: "General Surgeon", department: "General Surgery", phone: "9876543601", email: "mahesh.varma@hospital.in", licenseNumber: "AP/MC/2005/62345",
    schedules: [{ days: [1,2,3,4,5,6], slotStart: "09:00", slotEnd: "12:00", slotDuration: 20, maxPatients: 3, room: "OPD-601", fees: 700 }] },
  { firstName: "Padma", lastName: "Priya", specialization: "Laparoscopic Surgeon", department: "General Surgery", phone: "9876543602", email: "padma.priya@hospital.in", licenseNumber: "AP/MC/2010/62346",
    schedules: [{ days: [1,3,5], slotStart: "14:00", slotEnd: "17:00", slotDuration: 20, maxPatients: 3, room: "OPD-602", fees: 800 }] },
  { firstName: "Ravi", lastName: "Teja", specialization: "Surgical Oncologist", department: "General Surgery", phone: "9876543603", email: "ravi.teja@hospital.in", licenseNumber: "AP/MC/2008/62347",
    schedules: [{ days: [2,4], slotStart: "10:00", slotEnd: "14:00", slotDuration: 30, maxPatients: 2, room: "OPD-603", fees: 1000 }] },

  // Obstetrics & Gynecology (3 doctors)
  { firstName: "Swathi", lastName: "Krishna", specialization: "Obstetrician & Gynecologist", department: "Obstetrics & Gynecology", phone: "9876543701", email: "swathi.krishna@hospital.in", licenseNumber: "AP/MC/2007/72345",
    schedules: [{ days: [1,2,3,4,5,6], slotStart: "09:00", slotEnd: "13:00", slotDuration: 20, maxPatients: 3, room: "OPD-701", fees: 600 }] },
  { firstName: "Anusha", lastName: "Reddy", specialization: "Fertility Specialist", department: "Obstetrics & Gynecology", phone: "9876543702", email: "anusha.reddy@hospital.in", licenseNumber: "AP/MC/2012/72346",
    schedules: [{ days: [1,3,5], slotStart: "14:00", slotEnd: "17:00", slotDuration: 20, maxPatients: 3, room: "OPD-702", fees: 800 }] },
  { firstName: "Bharathi", lastName: "Devi", specialization: "Gynecologic Oncologist", department: "Obstetrics & Gynecology", phone: "9876543703", email: "bharathi.devi@hospital.in", licenseNumber: "AP/MC/2009/72347",
    schedules: [{ days: [2,4,6], slotStart: "10:00", slotEnd: "14:00", slotDuration: 20, maxPatients: 3, room: "OPD-703", fees: 900 }] },

  // Dermatology (2 doctors)
  { firstName: "Kiran", lastName: "Joshi", specialization: "Dermatologist", department: "Dermatology", phone: "9876543801", email: "kiran.joshi@hospital.in", licenseNumber: "AP/MC/2011/82345",
    schedules: [{ days: [1,2,3,4,5], slotStart: "09:00", slotEnd: "13:00", slotDuration: 15, maxPatients: 4, room: "OPD-801", fees: 500 }] },
  { firstName: "Neha", lastName: "Agarwal", specialization: "Cosmetic Dermatologist", department: "Dermatology", phone: "9876543802", email: "neha.agarwal@hospital.in", licenseNumber: "AP/MC/2014/82346",
    schedules: [{ days: [1,3,5], slotStart: "14:00", slotEnd: "17:00", slotDuration: 15, maxPatients: 4, room: "OPD-802", fees: 600 }] },

  // Ophthalmology (2 doctors)
  { firstName: "Sanjay", lastName: "Mehta", specialization: "Ophthalmologist", department: "Ophthalmology", phone: "9876543901", email: "sanjay.mehta@hospital.in", licenseNumber: "AP/MC/2008/92345",
    schedules: [{ days: [1,2,3,4,5,6], slotStart: "09:00", slotEnd: "13:00", slotDuration: 15, maxPatients: 4, room: "OPD-901", fees: 500 }] },
  { firstName: "Vidya", lastName: "Sagar", specialization: "Retina Specialist", department: "Ophthalmology", phone: "9876543902", email: "vidya.sagar@hospital.in", licenseNumber: "AP/MC/2012/92346",
    schedules: [{ days: [2,4,6], slotStart: "10:00", slotEnd: "14:00", slotDuration: 20, maxPatients: 3, room: "OPD-902", fees: 700 }] },

  // ENT (2 doctors)
  { firstName: "Harish", lastName: "Chandra", specialization: "ENT Surgeon", department: "ENT", phone: "9876544001", email: "harish.chandra@hospital.in", licenseNumber: "AP/MC/2009/10345",
    schedules: [{ days: [1,2,3,4,5], slotStart: "09:00", slotEnd: "13:00", slotDuration: 15, maxPatients: 4, room: "OPD-1001", fees: 500 }] },
  { firstName: "Rekha", lastName: "Bhat", specialization: "Audiologist & ENT", department: "ENT", phone: "9876544002", email: "rekha.bhat@hospital.in", licenseNumber: "AP/MC/2013/10346",
    schedules: [{ days: [1,3,5], slotStart: "14:00", slotEnd: "17:00", slotDuration: 15, maxPatients: 4, room: "OPD-1002", fees: 500 }] },

  // Pulmonology (2 doctors)
  { firstName: "Naresh", lastName: "Yadav", specialization: "Pulmonologist", department: "Pulmonology", phone: "9876544101", email: "naresh.yadav@hospital.in", licenseNumber: "AP/MC/2010/11345",
    schedules: [{ days: [1,2,3,4,5], slotStart: "09:00", slotEnd: "13:00", slotDuration: 20, maxPatients: 3, room: "OPD-1101", fees: 700 }] },
  { firstName: "Geeta", lastName: "Ramachandran", specialization: "Interventional Pulmonologist", department: "Pulmonology", phone: "9876544102", email: "geeta.ramachandran@hospital.in", licenseNumber: "AP/MC/2013/11346",
    schedules: [{ days: [2,4], slotStart: "14:00", slotEnd: "17:00", slotDuration: 20, maxPatients: 3, room: "OPD-1102", fees: 800 }] },

  // Gastroenterology (2 doctors)
  { firstName: "Vijay", lastName: "Shankar", specialization: "Gastroenterologist", department: "Gastroenterology", phone: "9876544201", email: "vijay.shankar@hospital.in", licenseNumber: "AP/MC/2007/12345B",
    schedules: [{ days: [1,2,3,4,5], slotStart: "09:00", slotEnd: "13:00", slotDuration: 20, maxPatients: 3, room: "OPD-1201", fees: 800 }] },
  { firstName: "Shobha", lastName: "Rani", specialization: "Hepatologist", department: "Gastroenterology", phone: "9876544202", email: "shobha.rani@hospital.in", licenseNumber: "AP/MC/2011/12346B",
    schedules: [{ days: [1,3,5], slotStart: "14:00", slotEnd: "17:00", slotDuration: 20, maxPatients: 3, room: "OPD-1202", fees: 900 }] },

  // Nephrology (2 doctors)
  { firstName: "Ajay", lastName: "Prasad", specialization: "Nephrologist", department: "Nephrology", phone: "9876544301", email: "ajay.prasad@hospital.in", licenseNumber: "AP/MC/2009/13345",
    schedules: [{ days: [1,2,3,4,5], slotStart: "09:00", slotEnd: "12:00", slotDuration: 20, maxPatients: 3, room: "OPD-1301", fees: 800 }] },
  { firstName: "Saroja", lastName: "Kumari", specialization: "Transplant Nephrologist", department: "Nephrology", phone: "9876544302", email: "saroja.kumari@hospital.in", licenseNumber: "AP/MC/2012/13346",
    schedules: [{ days: [2,4,6], slotStart: "10:00", slotEnd: "14:00", slotDuration: 20, maxPatients: 3, room: "OPD-1302", fees: 1000 }] },

  // Urology (2 doctors)
  { firstName: "Mohan", lastName: "Das", specialization: "Urologist", department: "Urology", phone: "9876544401", email: "mohan.das@hospital.in", licenseNumber: "AP/MC/2008/14345",
    schedules: [{ days: [1,2,3,4,5], slotStart: "09:00", slotEnd: "12:00", slotDuration: 20, maxPatients: 3, room: "OPD-1401", fees: 700 }] },
  { firstName: "Lavanya", lastName: "Sri", specialization: "Uro-Oncologist", department: "Urology", phone: "9876544402", email: "lavanya.sri@hospital.in", licenseNumber: "AP/MC/2013/14346",
    schedules: [{ days: [1,3,5], slotStart: "14:00", slotEnd: "17:00", slotDuration: 20, maxPatients: 3, room: "OPD-1402", fees: 900 }] },

  // Endocrinology (2 doctors)
  { firstName: "Ramana", lastName: "Murthy", specialization: "Endocrinologist", department: "Endocrinology", phone: "9876544501", email: "ramana.murthy@hospital.in", licenseNumber: "AP/MC/2010/15345",
    schedules: [{ days: [1,2,3,4,5], slotStart: "09:00", slotEnd: "13:00", slotDuration: 20, maxPatients: 3, room: "OPD-1501", fees: 700 }] },
  { firstName: "Jyothi", lastName: "Latha", specialization: "Thyroid Specialist", department: "Endocrinology", phone: "9876544502", email: "jyothi.latha@hospital.in", licenseNumber: "AP/MC/2014/15346",
    schedules: [{ days: [2,4,6], slotStart: "10:00", slotEnd: "13:00", slotDuration: 20, maxPatients: 3, room: "OPD-1502", fees: 600 }] },

  // Oncology (2 doctors)
  { firstName: "Chandra", lastName: "Sekhar", specialization: "Medical Oncologist", department: "Oncology", phone: "9876544601", email: "chandra.sekhar@hospital.in", licenseNumber: "AP/MC/2006/16345",
    schedules: [{ days: [1,2,3,4,5], slotStart: "09:00", slotEnd: "13:00", slotDuration: 30, maxPatients: 2, room: "OPD-1601", fees: 1000 }] },
  { firstName: "Madhavi", lastName: "Krishna", specialization: "Radiation Oncologist", department: "Oncology", phone: "9876544602", email: "madhavi.krishna@hospital.in", licenseNumber: "AP/MC/2011/16346",
    schedules: [{ days: [1,3,5], slotStart: "14:00", slotEnd: "17:00", slotDuration: 30, maxPatients: 2, room: "OPD-1602", fees: 1000 }] },

  // Psychiatry (2 doctors)
  { firstName: "Ashok", lastName: "Verma", specialization: "Psychiatrist", department: "Psychiatry", phone: "9876544701", email: "ashok.verma@hospital.in", licenseNumber: "AP/MC/2009/17345",
    schedules: [{ days: [1,2,3,4,5], slotStart: "10:00", slotEnd: "14:00", slotDuration: 30, maxPatients: 2, room: "OPD-1701", fees: 800 }] },
  { firstName: "Pallavi", lastName: "Menon", specialization: "Child Psychiatrist", department: "Psychiatry", phone: "9876544702", email: "pallavi.menon@hospital.in", licenseNumber: "AP/MC/2014/17346",
    schedules: [{ days: [2,4,6], slotStart: "10:00", slotEnd: "14:00", slotDuration: 30, maxPatients: 2, room: "OPD-1702", fees: 800 }] },

  // Rheumatology (1 doctor)
  { firstName: "Gopala", lastName: "Krishna", specialization: "Rheumatologist", department: "Rheumatology", phone: "9876544801", email: "gopala.krishna@hospital.in", licenseNumber: "AP/MC/2011/18345",
    schedules: [{ days: [1,3,5], slotStart: "09:00", slotEnd: "13:00", slotDuration: 20, maxPatients: 3, room: "OPD-1801", fees: 700 }] },

  // Plastic Surgery (1 doctor)
  { firstName: "Satish", lastName: "Kumar", specialization: "Plastic & Reconstructive Surgeon", department: "Plastic Surgery", phone: "9876544901", email: "satish.kumar@hospital.in", licenseNumber: "AP/MC/2008/19345",
    schedules: [{ days: [2,4], slotStart: "10:00", slotEnd: "14:00", slotDuration: 30, maxPatients: 2, room: "OPD-1901", fees: 1000 }] },

  // Anesthesiology (2 doctors)
  { firstName: "Balaji", lastName: "Rao", specialization: "Anesthesiologist", department: "Anesthesiology", phone: "9876545001", email: "balaji.rao@hospital.in", licenseNumber: "AP/MC/2007/20345",
    schedules: [] },
  { firstName: "Uma", lastName: "Maheshwari", specialization: "Critical Care Anesthesiologist", department: "Anesthesiology", phone: "9876545002", email: "uma.maheshwari@hospital.in", licenseNumber: "AP/MC/2012/20346",
    schedules: [] },

  // Dental (2 doctors)
  { firstName: "Sridhar", lastName: "Reddy", specialization: "Oral & Maxillofacial Surgeon", department: "Dental", phone: "9876545101", email: "sridhar.reddy@hospital.in", licenseNumber: "AP/DC/2010/21345",
    schedules: [{ days: [1,2,3,4,5], slotStart: "09:00", slotEnd: "13:00", slotDuration: 20, maxPatients: 3, room: "Dental-01", fees: 500 }] },
  { firstName: "Yamini", lastName: "Sharma", specialization: "Prosthodontist", department: "Dental", phone: "9876545102", email: "yamini.sharma@hospital.in", licenseNumber: "AP/DC/2013/21346",
    schedules: [{ days: [1,3,5], slotStart: "14:00", slotEnd: "17:00", slotDuration: 20, maxPatients: 3, room: "Dental-02", fees: 400 }] },

  // Neonatology (1 doctor)
  { firstName: "Leela", lastName: "Prasad", specialization: "Neonatologist", department: "Neonatology", phone: "9876545201", email: "leela.prasad@hospital.in", licenseNumber: "AP/MC/2010/22345",
    schedules: [] },

  // Cardiothoracic Surgery (1 doctor)
  { firstName: "Nagendra", lastName: "Babu", specialization: "Cardiothoracic Surgeon", department: "Cardiothoracic Surgery", phone: "9876545301", email: "nagendra.babu@hospital.in", licenseNumber: "AP/MC/2005/23345",
    schedules: [{ days: [1,3,5], slotStart: "09:00", slotEnd: "12:00", slotDuration: 30, maxPatients: 2, room: "OPD-2301", fees: 1200 }] },

  // Neurosurgery (1 doctor)
  { firstName: "Raghunath", lastName: "Rao", specialization: "Neurosurgeon", department: "Neurosurgery", phone: "9876545401", email: "raghunath.rao@hospital.in", licenseNumber: "AP/MC/2006/24345",
    schedules: [{ days: [2,4,6], slotStart: "09:00", slotEnd: "12:00", slotDuration: 30, maxPatients: 2, room: "OPD-2401", fees: 1200 }] },

  // Vascular Surgery (1 doctor)
  { firstName: "Prabhakar", lastName: "Reddy", specialization: "Vascular Surgeon", department: "Vascular Surgery", phone: "9876545501", email: "prabhakar.reddy@hospital.in", licenseNumber: "AP/MC/2009/25345",
    schedules: [{ days: [1,3,5], slotStart: "10:00", slotEnd: "13:00", slotDuration: 20, maxPatients: 3, room: "OPD-2501", fees: 900 }] },

  // Pain Management (1 doctor)
  { firstName: "Sarita", lastName: "Jain", specialization: "Pain Management Specialist", department: "Pain Management", phone: "9876545601", email: "sarita.jain@hospital.in", licenseNumber: "AP/MC/2012/26345",
    schedules: [{ days: [1,3,5], slotStart: "14:00", slotEnd: "17:00", slotDuration: 20, maxPatients: 3, room: "OPD-2601", fees: 700 }] },

  // Physical Medicine & Rehabilitation (1 doctor)
  { firstName: "Girish", lastName: "Nair", specialization: "Physiatrist", department: "Physical Medicine & Rehabilitation", phone: "9876545701", email: "girish.nair@hospital.in", licenseNumber: "AP/MC/2011/27345",
    schedules: [{ days: [1,2,3,4,5], slotStart: "09:00", slotEnd: "12:00", slotDuration: 20, maxPatients: 3, room: "PMR-01", fees: 500 }] },

  // Infectious Diseases (1 doctor)
  { firstName: "Arjun", lastName: "Kapoor", specialization: "Infectious Disease Specialist", department: "Infectious Diseases", phone: "9876545801", email: "arjun.kapoor@hospital.in", licenseNumber: "AP/MC/2010/28345",
    schedules: [{ days: [1,3,5], slotStart: "09:00", slotEnd: "13:00", slotDuration: 20, maxPatients: 3, room: "OPD-2801", fees: 700 }] },

  // Hematology (1 doctor)
  { firstName: "Nandini", lastName: "Rao", specialization: "Hematologist", department: "Hematology", phone: "9876545901", email: "nandini.rao@hospital.in", licenseNumber: "AP/MC/2009/29345",
    schedules: [{ days: [2,4], slotStart: "10:00", slotEnd: "14:00", slotDuration: 20, maxPatients: 3, room: "OPD-2901", fees: 800 }] },

  // Interventional Radiology (1 doctor)
  { firstName: "Varun", lastName: "Sharma", specialization: "Interventional Radiologist", department: "Interventional Radiology", phone: "9876546001", email: "varun.sharma@hospital.in", licenseNumber: "AP/MC/2011/30345",
    schedules: [{ days: [1,3,5], slotStart: "09:00", slotEnd: "12:00", slotDuration: 30, maxPatients: 2, room: "IR-01", fees: 1000 }] },

  // Emergency (2 doctors)
  { firstName: "Kishore", lastName: "Babu", specialization: "Emergency Medicine Physician", department: "Emergency", phone: "9876546101", email: "kishore.babu@hospital.in", licenseNumber: "AP/MC/2010/31345",
    schedules: [] },
  { firstName: "Preethi", lastName: "Das", specialization: "Trauma Surgeon", department: "Emergency", phone: "9876546102", email: "preethi.das@hospital.in", licenseNumber: "AP/MC/2013/31346",
    schedules: [] },

  // ICU (2 doctors)
  { firstName: "Raghav", lastName: "Iyer", specialization: "Intensivist", department: "ICU", phone: "9876546201", email: "raghav.iyer@hospital.in", licenseNumber: "AP/MC/2008/32345",
    schedules: [] },
  { firstName: "Suma", lastName: "Reddy", specialization: "Critical Care Specialist", department: "ICU", phone: "9876546202", email: "suma.reddy@hospital.in", licenseNumber: "AP/MC/2012/32346",
    schedules: [] },

  // Radiology (2 doctors)
  { firstName: "Venu", lastName: "Gopal", specialization: "Diagnostic Radiologist", department: "Radiology", phone: "9876546301", email: "venu.gopal@hospital.in", licenseNumber: "AP/MC/2009/33345",
    schedules: [] },
  { firstName: "Aparna", lastName: "Krishnan", specialization: "Musculoskeletal Radiologist", department: "Radiology", phone: "9876546302", email: "aparna.krishnan@hospital.in", licenseNumber: "AP/MC/2014/33346",
    schedules: [] },

  // Pathology (2 doctors)
  { firstName: "Sarath", lastName: "Chandra", specialization: "Pathologist", department: "Pathology", phone: "9876546401", email: "sarath.chandra@hospital.in", licenseNumber: "AP/MC/2008/34345",
    schedules: [] },
  { firstName: "Gayathri", lastName: "Devi", specialization: "Microbiologist", department: "Pathology", phone: "9876546402", email: "gayathri.devi@hospital.in", licenseNumber: "AP/MC/2012/34346",
    schedules: [] },
];

export async function seedDoctors() {
  console.log("[DoctorSeed] Starting medical doctors seed...");

  const deptMap: Record<string, number> = {};

  const allDepts = await pool.query(`SELECT id, name FROM departments`);
  for (const row of allDepts.rows) {
    deptMap[row.name] = row.id;
  }

  for (const dept of MEDICAL_DEPARTMENTS) {
    if (!deptMap[dept.name]) {
      const ins = await pool.query(
        `INSERT INTO departments (name, description, is_active) VALUES ($1, $2, true) RETURNING id`,
        [dept.name, dept.description]
      );
      deptMap[dept.name] = ins.rows[0].id;
      console.log(`  [Dept] Created: ${dept.name} (ID: ${ins.rows[0].id})`);
    }
  }

  let insertedDoctors = 0;
  let skippedDoctors = 0;
  let insertedSchedules = 0;

  for (const doc of DOCTORS) {
    const deptId = deptMap[doc.department];
    if (!deptId) {
      console.log(`  [WARN] Department not found: ${doc.department} for Dr. ${doc.firstName} ${doc.lastName}`);
      continue;
    }

    // Deduplicate on license_number OR (first_name + last_name + department).
    // The name+department check protects against duplicates being re-created when
    // a doctor was originally seeded with a different license number (e.g. legacy seed).
    const existing = await pool.query(
      `SELECT id FROM doctors
        WHERE license_number = $1
           OR (LOWER(first_name) = LOWER($2) AND LOWER(last_name) = LOWER($3) AND department_id = $4)
        LIMIT 1`,
      [doc.licenseNumber, doc.firstName, doc.lastName, deptId]
    );
    let doctorId: number;

    if (existing.rows.length > 0) {
      doctorId = existing.rows[0].id;
      skippedDoctors++;
    } else {
      const ins = await pool.query(
        `INSERT INTO doctors (first_name, last_name, specialization, department_id, phone, email, license_number, is_available)
         VALUES ($1, $2, $3, $4, $5, $6, $7, true) RETURNING id`,
        [doc.firstName, doc.lastName, doc.specialization, deptId, doc.phone, doc.email, doc.licenseNumber]
      );
      doctorId = ins.rows[0].id;
      insertedDoctors++;
    }

    for (const sched of doc.schedules) {
      for (const day of sched.days) {
        const schedExists = await pool.query(
          `SELECT id FROM doctor_opd_schedules WHERE doctor_id = $1 AND day_of_week = $2 AND slot_start = $3`,
          [doctorId, day, sched.slotStart]
        );
        if (schedExists.rows.length === 0) {
          await pool.query(
            `INSERT INTO doctor_opd_schedules (doctor_id, branch_id, department_id, day_of_week, slot_start, slot_end, slot_duration_min, max_patients_per_slot, consultation_room, consultation_fees, effective_from)
             VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_DATE)`,
            [doctorId, deptId, day, sched.slotStart, sched.slotEnd, sched.slotDuration, sched.maxPatients, sched.room, sched.fees]
          );
          insertedSchedules++;
        }
      }
    }
  }

  console.log(`[DoctorSeed] Complete: ${insertedDoctors} doctors inserted, ${skippedDoctors} skipped (existing), ${insertedSchedules} schedule slots created`);
  console.log(`[DoctorSeed] Total departments: ${Object.keys(deptMap).length}`);
}
