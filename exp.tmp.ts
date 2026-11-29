const m = await import(process.argv[2]!)
console.log(Object.keys(m).length)
