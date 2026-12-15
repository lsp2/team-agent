#pragma once
#include "processor.hpp"
#include "pugixml.hpp"

namespace local::office {
using Node = pugi::xml_node;
pugi::xml_document xml(const Zip& zip, const string& part);
void save_xml(Zip& zip, const string& part, const pugi::xml_document& document);
string name(Node node);
Node child(Node parent, const char* type);
std::vector<Node> children(Node parent, const char* type);
std::vector<Node> descendants(Node parent, const char* type);
Node relationship(Node root, const string& id);
string target(Node relation, const string& root, const string& folder);
void attribute(Node node, const char* key, const string& value);
std::vector<string> lines(const string& text);
string text_in(Node parent, const char* type);
size_t replace_runs(Node parent, const string& find, const string& replacement);
Json page(const string& title, const std::vector<string>& paragraphs, int offset);
Json read_excel(const Zip& zip, const Request& request);
void write_excel(Zip& zip, const Request& request);
Json read_slides(const Zip& zip, const Request& request);
void write_slides(Zip& zip, const Request& request);
}
