/**
 * syllabusMappingSchema.ts
 *
 * Database schema and migration helper for TNPSC Complete Syllabus to Textbook Mapping System.
 * Creates and verifies:
 * - tnpsc_syllabus_topics (All official TNPSC General Studies topics for Units I-VI)
 * - syllabus_topic_mappings (Many-to-many relationship linking TNPSC topics to Standards 6th-12th, Subjects, Lessons, and Subtopics)
 * - syllabus_import_jobs (Audit trail of import jobs and validation scores)
 * - syllabus_validation_reports (Full audit report per exam/unit)
 */

import pool from '../db';

export async function ensureSyllabusMappingSchema(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Master TNPSC Syllabus Topics
    await client.query(`
      CREATE TABLE IF NOT EXISTS tnpsc_syllabus_topics (
        id VARCHAR(120) PRIMARY KEY,
        exam_id VARCHAR(50) NOT NULL,
        unit_number INT NOT NULL,
        unit_title TEXT NOT NULL,
        topic_name TEXT NOT NULL,
        topic_code VARCHAR(50),
        is_current_affairs BOOLEAN DEFAULT false,
        display_order INT DEFAULT 0,
        is_active BOOLEAN DEFAULT true,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_tnpsc_syllabus_topics_lookup 
        ON tnpsc_syllabus_topics (exam_id, unit_number, display_order);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tnpsc_syllabus_topics_uniq 
        ON tnpsc_syllabus_topics (exam_id, unit_number, topic_name);
    `);

    // 2. Many-to-Many Mappings: TNPSC Topic -> Standard (6th-12th) -> Subject -> Textbook Unit -> Lesson -> Subtopics
    await client.query(`
      CREATE TABLE IF NOT EXISTS syllabus_topic_mappings (
        id SERIAL PRIMARY KEY,
        syllabus_topic_id VARCHAR(120) REFERENCES tnpsc_syllabus_topics(id) ON DELETE CASCADE,
        exam_id VARCHAR(50) NOT NULL,
        unit_number INT NOT NULL,
        standard_number INT NOT NULL,
        subject_name TEXT NOT NULL,
        term VARCHAR(50) DEFAULT 'Term 1',
        textbook_unit_title TEXT,
        textbook_material_id INT,
        lesson_id VARCHAR(120),
        lesson_number VARCHAR(50) NOT NULL,
        lesson_title TEXT NOT NULL,
        subtopics JSONB DEFAULT '[]'::jsonb,
        mapping_status VARCHAR(50) NOT NULL DEFAULT 'FULLY MAPPED',
        confidence_score NUMERIC(5,2) DEFAULT 100.0,
        verification_notes TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_syllabus_topic_mappings_topic 
        ON syllabus_topic_mappings (syllabus_topic_id);
      CREATE INDEX IF NOT EXISTS idx_syllabus_topic_mappings_hierarchy 
        ON syllabus_topic_mappings (exam_id, unit_number, standard_number, subject_name);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_syllabus_topic_mappings_uniq 
        ON syllabus_topic_mappings (syllabus_topic_id, standard_number, subject_name, lesson_number, lesson_title);
    `);

    // 3. Syllabus Import Jobs (Tracks execution, parameters, counts, and status)
    await client.query(`
      CREATE TABLE IF NOT EXISTS syllabus_import_jobs (
        id VARCHAR(80) PRIMARY KEY,
        exam_id VARCHAR(50) NOT NULL,
        unit_number INT,
        target_standards JSONB DEFAULT '[]'::jsonb,
        status VARCHAR(50) NOT NULL DEFAULT 'completed',
        total_topics INT DEFAULT 0,
        fully_mapped_topics INT DEFAULT 0,
        partially_mapped_topics INT DEFAULT 0,
        missing_topics INT DEFAULT 0,
        current_affairs_topics INT DEFAULT 0,
        total_lessons INT DEFAULT 0,
        total_subtopics INT DEFAULT 0,
        audit_summary JSONB DEFAULT '{}'::jsonb,
        error_message TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 4. Syllabus Validation & Coverage Reports
    await client.query(`
      CREATE TABLE IF NOT EXISTS syllabus_validation_reports (
        id SERIAL PRIMARY KEY,
        exam_id VARCHAR(50) NOT NULL,
        unit_number INT NOT NULL,
        report_data JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_syllabus_val_reports 
        ON syllabus_validation_reports (exam_id, unit_number);
    `);

    // 5. Strict Syllabus Textbook Mappings (Full Traceability per Section 9 of Master Spec + Unified Lesson Mapping Engine)
    await client.query(`
      CREATE TABLE IF NOT EXISTS syllabus_textbook_mappings (
        id SERIAL PRIMARY KEY,
        tnpsc_group VARCHAR(50) NOT NULL,
        subject VARCHAR(100) NOT NULL,
        tnpsc_unit VARCHAR(100) NOT NULL,
        standard INT NOT NULL,
        medium VARCHAR(30) NOT NULL DEFAULT 'English',
        term VARCHAR(50),
        volume VARCHAR(50),
        syllabus_unit_id INT,
        syllabus_lesson_id VARCHAR(120),
        textbook_id INT,
        textbook_unit_number VARCHAR(50),
        textbook_unit_title TEXT,
        lesson_number VARCHAR(50) NOT NULL,
        lesson_title TEXT NOT NULL,
        matched_topics JSONB DEFAULT '[]'::jsonb,
        syllabus_reference TEXT,
        textbook_page_reference TEXT,
        source_page_start INT,
        source_page_end INT,
        matched_pages JSONB DEFAULT '[]'::jsonb,
        match_strategy VARCHAR(40) NOT NULL DEFAULT 'exact',
        similarity_score NUMERIC(5,2) NOT NULL DEFAULT 100.0,
        candidate_matches JSONB DEFAULT '[]'::jsonb,
        mapping_status VARCHAR(50) NOT NULL DEFAULT 'FULLY MAPPED',
        verification_status VARCHAR(50) NOT NULL DEFAULT 'VERIFIED',
        review_notes TEXT,
        reviewed_by VARCHAR(100),
        reviewed_at TIMESTAMPTZ,
        import_batch_id VARCHAR(100),
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      ALTER TABLE syllabus_textbook_mappings ADD COLUMN IF NOT EXISTS medium VARCHAR(30) NOT NULL DEFAULT 'English';
      ALTER TABLE syllabus_textbook_mappings ADD COLUMN IF NOT EXISTS term VARCHAR(50);
      ALTER TABLE syllabus_textbook_mappings ADD COLUMN IF NOT EXISTS volume VARCHAR(50);
      ALTER TABLE syllabus_textbook_mappings ADD COLUMN IF NOT EXISTS syllabus_unit_id INT;
      ALTER TABLE syllabus_textbook_mappings ADD COLUMN IF NOT EXISTS syllabus_lesson_id VARCHAR(120);
      ALTER TABLE syllabus_textbook_mappings ADD COLUMN IF NOT EXISTS source_page_start INT;
      ALTER TABLE syllabus_textbook_mappings ADD COLUMN IF NOT EXISTS source_page_end INT;
      ALTER TABLE syllabus_textbook_mappings ADD COLUMN IF NOT EXISTS matched_pages JSONB DEFAULT '[]'::jsonb;
      ALTER TABLE syllabus_textbook_mappings ADD COLUMN IF NOT EXISTS match_strategy VARCHAR(40) NOT NULL DEFAULT 'exact';
      ALTER TABLE syllabus_textbook_mappings ADD COLUMN IF NOT EXISTS similarity_score NUMERIC(5,2) NOT NULL DEFAULT 100.0;
      ALTER TABLE syllabus_textbook_mappings ADD COLUMN IF NOT EXISTS candidate_matches JSONB DEFAULT '[]'::jsonb;
      ALTER TABLE syllabus_textbook_mappings ADD COLUMN IF NOT EXISTS review_notes TEXT;
      ALTER TABLE syllabus_textbook_mappings ADD COLUMN IF NOT EXISTS failure_reason TEXT;
      ALTER TABLE syllabus_textbook_mappings ADD COLUMN IF NOT EXISTS audit_history JSONB DEFAULT '[]'::jsonb;
      ALTER TABLE syllabus_textbook_mappings ADD COLUMN IF NOT EXISTS reviewed_by VARCHAR(100);
      ALTER TABLE syllabus_textbook_mappings ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
      DROP INDEX IF EXISTS uq_syllabus_textbook_mappings_dedupe;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_syllabus_textbook_mappings_dedupe
        ON syllabus_textbook_mappings (tnpsc_group, subject, tnpsc_unit, standard, medium, lesson_number, lesson_title);
      CREATE INDEX IF NOT EXISTS idx_stm_group_subject_std
        ON syllabus_textbook_mappings (tnpsc_group, subject, standard, medium);
      CREATE INDEX IF NOT EXISTS idx_stm_verification_status
        ON syllabus_textbook_mappings (verification_status, mapping_status);
      CREATE INDEX IF NOT EXISTS idx_stm_syllabus_lesson_id
        ON syllabus_textbook_mappings (syllabus_lesson_id);
      CREATE INDEX IF NOT EXISTS idx_stm_textbook_id
        ON syllabus_textbook_mappings (textbook_id);
    `);

    await client.query('COMMIT');
    console.log('[SyllabusMapping] Schema tables and indexes verified successfully.');
  } catch (err: any) {
    await client.query('ROLLBACK');
    console.error('[SyllabusMapping] Failed to ensure schema:', err);
    throw err;
  } finally {
    client.release();
  }
}

