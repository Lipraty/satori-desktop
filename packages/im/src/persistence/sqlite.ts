import SQLite from '@cordisjs/database-sqlite'

export default class ImSQLite extends SQLite {
  override async start() {
    await super.start()
    try {
      await this.withTransaction(async () => {
        this.makeMessageSequenceNullable()
        // The original cache keyed direct channels by peer, not by Satori channel.
        // Minato reconciles fields and indexes, but does not rewrite an existing primary key.
        if (!this.db.prepare("SELECT 1 FROM pragma_table_info('chat_channels') WHERE name = 'peer' AND pk > 0").get()) return
        const columns = this.db.prepare("PRAGMA table_info('chat_channels')").all() as unknown as Array<{
          name: string, type: string, notnull: number, dflt_value: string | null
        }>
        const quote = (name: string) => `"${name.replace(/"/g, '""')}"`
        const fields = columns.map(({ name }) => quote(name)).join(', ')
        const definitions = columns.map(({ name, type, notnull, dflt_value }) =>
          `${quote(name)} ${type}${notnull && name !== 'peer' ? ' NOT NULL' : ''}${dflt_value == null ? '' : ` DEFAULT ${dflt_value}`}`)
        const objects = this.db.prepare(`SELECT sql FROM sqlite_schema
          WHERE tbl_name = 'chat_channels' AND type IN ('index', 'trigger') AND sql IS NOT NULL`).all()
        this.db.exec(`
          ALTER TABLE chat_channels RENAME TO legacy_chat_channels;
          CREATE TABLE chat_channels (${definitions.join(', ')}, PRIMARY KEY (source_id, platform, channel_id));
          INSERT INTO chat_channels (${fields}) SELECT ${fields} FROM legacy_chat_channels;
          DROP TABLE legacy_chat_channels;
        `)
        for (const { sql } of objects) this.db.exec(sql as string)
      })
    } catch (error) {
      await this.stop()
      throw error
    }
  }

  private makeMessageSequenceNullable() {
    const table = this.db.prepare(`SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'messages'
      AND EXISTS (SELECT 1 FROM pragma_table_info('messages') WHERE name = 'seq' AND "notnull" = 1)`).get()
    if (typeof table?.sql !== 'string') return
    const definition = table.sql.slice(table.sql.indexOf('('))
    const nullable = definition.replace(/([,(]\s*(?:"seq"|`seq`|\[seq\]|seq)\s+INTEGER)\s+NOT\s+NULL\b/i, '$1')
    if (nullable === definition) throw new Error('Cannot upgrade the legacy message sequence column.')

    // Rebuild the table for bundled SQLite versions that cannot alter nullability.
    // Keep its table constraints, explicit indexes, triggers and UID high watermark.
    const objects = this.db.prepare(`SELECT sql FROM sqlite_schema
      WHERE tbl_name = 'messages' AND type IN ('index', 'trigger') AND sql IS NOT NULL`).all()
    let lastUid: unknown
    if (this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'sqlite_sequence'").get()) {
      const sequence = this.db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'messages'")
      sequence.setReadBigInts(true)
      lastUid = sequence.get()?.seq
    }
    this.db.exec(`
      CREATE TABLE messages_nullable ${nullable};
      INSERT INTO messages_nullable SELECT * FROM messages;
      DROP TABLE messages;
      ALTER TABLE messages_nullable RENAME TO messages;
    `)
    for (const { sql } of objects) this.db.exec(sql as string)
    if (typeof lastUid === 'bigint') {
      this.db.prepare("DELETE FROM sqlite_sequence WHERE name = 'messages'").run()
      this.db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('messages', ?)").run(lastUid)
    }
  }
}
