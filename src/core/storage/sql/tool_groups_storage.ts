import { ToolsGroupDTO, normalizeOnDemandIds } from '../../types/tools.js'
import { SqlDriver } from '../driver/types.js'
import { SqlKvStorage, TableSpec, parseJson } from '../sql_storage.js'
import { stampTimestamps } from './shareable.js'
import { TOOLS_GROUPS } from './tables.js'

const spec: TableSpec<ToolsGroupDTO> = {
  table: TOOLS_GROUPS.table,
  columns: TOOLS_GROUPS.columns,
  indexes: [{ columns: ['name'], name: 'idx_tools_groups_name' }],
  filterable: ['id', 'name', 'description', 'isDefault'],
  boolean: ['isDefault'],
  toRecord(group, id) {
    const { name, description, toolIds, isDefault, createdAt, updatedAt } = group
    return {
      id,
      name: name || '',
      description: description || '',
      toolIds: JSON.stringify(toolIds || []),
      onDemandToolIds: JSON.stringify(normalizeOnDemandIds(toolIds, group.onDemandToolIds)),
      isDefault: isDefault ? 1 : 0,
      createdAt: createdAt || '',
      updatedAt: updatedAt || '',
    }
  },
  fromRecord(record) {
    if (!record) return null
    return new ToolsGroupDTO({
      id: record.id as string,
      name: record.name as string,
      description: record.description as string,
      toolIds: parseJson<string[]>(record.toolIds, []),
      onDemandToolIds: parseJson<string[]>(record.onDemandToolIds, []),
      isDefault: Boolean(record.isDefault),
      createdAt: record.createdAt as string,
      updatedAt: record.updatedAt as string,
    })
  },
}

export class SqlToolsGroupStorage extends SqlKvStorage<ToolsGroupDTO> {
  constructor(driver: SqlDriver) {
    super(driver, spec)
  }

  getName(): string {
    return 'SqlToolsGroupStorage'
  }

  async setItem(id: string, group: ToolsGroupDTO): Promise<string> {
    stampTimestamps(group)
    return super.setItem(id, group)
  }
}

export { spec as toolsGroupSpec }
