import {readFile, writeFile} from 'node:fs/promises';
import {evaluateTopTen} from './top10.mjs';

const [inputFile, outputFile] = process.argv.slice(2);
if (!inputFile) throw new Error('Usage: node top10-cli.mjs INPUT.json [OUTPUT.json]');

const input = JSON.parse(await readFile(inputFile, 'utf8'));
const result = `${JSON.stringify(evaluateTopTen(input), null, 2)}\n`;
if (outputFile) await writeFile(outputFile, result, {encoding: 'utf8', flag: 'wx'});
else process.stdout.write(result);
