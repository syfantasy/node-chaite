/** A fresh set belongs to one top-level sendMessage, including its tool rounds. */
export function mountOnDemand(resident, candidates, active, allowed, choice) {
    const permitted = (name) => !allowed?.length || allowed.includes(name);
    const tools = resident.filter(t => permitted(t.function.name));
    const names = new Set(tools.map(t => t.function.name));
    const directory = new Map();
    for (const tool of candidates) {
        const name = tool.function.name;
        if (permitted(name) && !names.has(name) && !directory.has(name))
            directory.set(name, tool);
    }
    if (!directory.size)
        return tools;
    const command = 'activate_tools';
    // If a caller restricts the helper or owns its name, preserve normal access to allowed tools.
    if (!permitted(command) || names.has(command) || directory.has(command)) {
        return [...tools, ...directory.values()];
    }
    if (choice?.type === 'specified') {
        for (const name of choice.tools || [])
            if (directory.has(name))
                active.add(name);
    }
    const summary = [...directory].map(([name, t]) => name + '：' + (t.shortDescription?.trim() || t.function.description?.trim() || name).replace(/\s+/g, ' '));
    tools.push({
        name: command, type: 'function',
        function: {
            name: command,
            description: ['需要以下尚未挂载的工具时，先一次激活所需工具。下一轮即可直接调用，本次回复期间有效。', ...summary].join('\n'),
            parameters: {
                type: 'object', required: ['tools'],
                properties: {
                    tools: { type: 'array', description: '工具名列表', items: { type: 'string', description: '工具名', enum: [...directory.keys()] } },
                },
            },
        },
        async run({ tools: requested }) {
            if (!Array.isArray(requested) || !requested.length ||
                !requested.every(name => typeof name === 'string' && directory.has(name))) {
                return '请仅选择目录中的有效工具名。';
            }
            const added = [...new Set(requested)].filter(name => !active.has(name));
            for (const name of added)
                active.add(name);
            return added.length ? '下一轮可直接调用：' + added.join(', ') : '所选工具已激活，请直接调用。';
        },
    });
    // Keep the directory unchanged. Only append tools, in activation order.
    for (const name of active) {
        const tool = directory.get(name);
        if (tool)
            tools.push(tool);
    }
    return tools;
}
